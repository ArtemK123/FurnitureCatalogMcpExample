import { formatCents, usdToCents } from "./money.js";
import type { CatalogProduct } from "./types.js";

const STOPWORDS = new Set([
  "a",
  "an",
  "the",
  "for",
  "with",
  "and",
  "or",
  "of",
  "to",
  "my",
  "me",
  "some",
  "please",
  "want",
  "need",
  "looking",
  "show",
  "find",
  "under",
  "below",
  "less",
  "than",
  "max",
  "budget",
  "usd",
  "dollar",
  "dollars",
  "small",
  "nice",
  "good",
  "piece",
  "furniture",
  "something",
  "that",
  "this",
  "from",
  "into",
  "your",
  "just",
  "can",
  "you",
  "help",
  "only",
  "stock",
]);

export type AppliedFilters = {
  keyword: string;
  category: string;
  maxPrice?: number;
  availableOnly: boolean;
  limit: number;
};

export type FindInput = {
  brief?: string;
  keyword?: string;
  category?: string;
  maxPrice?: number;
  availableOnly?: boolean;
  limit?: number;
};

export function interpretBrief(input: FindInput): AppliedFilters {
  const brief = input.brief?.trim() ?? "";
  let maxPrice = input.maxPrice;
  if (maxPrice == null && brief) {
    const price = brief.match(/(?:under|below|max|less than|at most)\s*\$?\s*(\d+(?:\.\d{1,2})?)/i);
    if (price) maxPrice = Number(price[1]);
  }

  let availableOnly = input.availableOnly ?? false;
  if (input.availableOnly == null && /\b(in stock|available only)\b/i.test(brief)) {
    availableOnly = true;
  }

  const briefForWords = brief.replace(/(?:under|below|max|less than|at most)\s*\$?\s*\d+(?:\.\d{1,2})?/gi, " ");
  const rawKeyword = input.keyword?.trim() || briefForWords;
  const keyword = contentTokens(rawKeyword).join(" ");

  return {
    keyword,
    category: input.category?.trim() ?? "",
    ...(maxPrice != null ? { maxPrice } : {}),
    availableOnly,
    limit: clampLimit(input.limit),
  };
}

export function filterProducts(products: CatalogProduct[], applied: AppliedFilters): CatalogProduct[] {
  return products.filter((product) => {
    if (applied.availableOnly && !product.availableForSale) return false;
    if (applied.maxPrice != null && product.priceCents > usdToCents(applied.maxPrice)) return false;
    if (applied.category && !matchesCategory(product, applied.category)) return false;
    if (applied.keyword && !matchesKeyword(product, applied.keyword)) return false;
    return true;
  });
}

export function explainMatch(product: CatalogProduct, applied: AppliedFilters): string {
  const bits: string[] = [];
  if (applied.keyword) bits.push(`matches "${applied.keyword}"`);
  if (applied.category) bits.push(`category ${applied.category}`);
  const money =
    product.currency === "USD"
      ? `${formatCents(product.priceCents)} USD`
      : `${formatCents(product.priceCents)} ${product.currency}`;
  bits.push(money);
  if (applied.maxPrice != null) bits.push(`within ${applied.maxPrice} USD`);
  bits.push(product.availableForSale ? "available" : "not available for sale");
  const [first, ...rest] = bits;
  const head = first.charAt(0).toUpperCase() + first.slice(1);
  return `${[head, ...rest].join(", ")}.`;
}

function matchesKeyword(product: CatalogProduct, keyword: string): boolean {
  const tokens = contentTokens(keyword);
  if (tokens.length === 0) return true;
  const haystack = [product.title, product.handle, product.productType, product.description, ...product.tags]
    .join("\n")
    .toLowerCase();
  return tokens.every((token) => haystack.includes(token));
}

function matchesCategory(product: CatalogProduct, category: string): boolean {
  const needle = category.toLowerCase();
  const fields = [product.productType, product.title, ...product.tags];
  return fields.some((field) => field.toLowerCase().includes(needle));
}

function contentTokens(text: string): string[] {
  return text
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((word) => word.length >= 3 && !STOPWORDS.has(word));
}

function clampLimit(limit: number | undefined): number {
  if (limit == null || !Number.isFinite(limit)) return 8;
  return Math.max(1, Math.min(20, Math.floor(limit)));
}
