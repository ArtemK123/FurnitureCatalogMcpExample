import { parseAmountToCents } from "./money.js";
import { PRODUCT_BY_HANDLE, PRODUCT_BY_ID, SEARCH_ALL, SEARCH_WITH_KEYWORD } from "./queries.js";
import type { Catalog, CatalogProduct, CatalogVariant } from "./types.js";

export class CatalogError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "CatalogError";
  }
}

type Money = { amount?: string; currencyCode?: string };

type GqlVariant = {
  id?: string;
  title?: string;
  availableForSale?: boolean;
  price?: Money;
  selectedOptions?: Array<{ name?: string; value?: string }>;
};

type GqlProduct = {
  id?: string;
  handle?: string;
  title?: string;
  description?: string;
  productType?: string;
  tags?: string[];
  availableForSale?: boolean;
  priceRange?: { minVariantPrice?: Money };
  featuredImage?: { url?: string } | null;
  variants?: { edges?: Array<{ node?: GqlVariant }> };
};

export class HavenCatalog implements Catalog {
  constructor(private readonly url: string) {}

  async search(keyword?: string): Promise<CatalogProduct[]> {
    const trimmed = keyword?.trim();
    const data = trimmed
      ? await this.graphql<{ products?: { edges?: Array<{ node?: GqlProduct }> } }>(SEARCH_WITH_KEYWORD, {
          q: trimmed,
        })
      : await this.graphql<{ products?: { edges?: Array<{ node?: GqlProduct }> } }>(SEARCH_ALL);
    const edges = data.products?.edges ?? [];
    return edges.flatMap((edge) => {
      const product = edge.node ? mapProduct(edge.node) : null;
      return product ? [product] : [];
    });
  }

  async getById(id: string): Promise<CatalogProduct | null> {
    const data = await this.graphql<{ product?: GqlProduct | null }>(PRODUCT_BY_ID, { id });
    return data.product ? mapProduct(data.product) : null;
  }

  async getByHandle(handle: string): Promise<CatalogProduct | null> {
    const data = await this.graphql<{ product?: GqlProduct | null }>(PRODUCT_BY_HANDLE, { handle });
    return data.product ? mapProduct(data.product) : null;
  }

  private async graphql<T>(query: string, variables?: Record<string, string>): Promise<T> {
    let response: Response;
    try {
      response = await fetch(this.url, {
        method: "POST",
        headers: {
          accept: "application/json",
          "content-type": "application/json",
          "user-agent": "furniture-catalog-mcp",
        },
        body: JSON.stringify({ query, variables }),
        signal: AbortSignal.timeout(15_000),
      });
    } catch {
      throw new CatalogError("I could not reach the furniture catalog.");
    }
    if (!response.ok) {
      throw new CatalogError("The furniture catalog returned an unexpected status.");
    }
    let json: { data?: T; errors?: unknown[] };
    try {
      json = (await response.json()) as { data?: T; errors?: unknown[] };
    } catch {
      throw new CatalogError("The furniture catalog sent a response I could not read.");
    }
    if (json.errors?.length) {
      throw new CatalogError("The furniture catalog could not run that query.");
    }
    if (!json.data) {
      throw new CatalogError("The furniture catalog sent an empty response.");
    }
    return json.data;
  }
}

function mapProduct(node: GqlProduct): CatalogProduct | null {
  const price = node.priceRange?.minVariantPrice;
  if (!node.id || !node.handle || !node.title || !price?.amount || !price.currencyCode) return null;
  let priceCents: number;
  try {
    priceCents = parseAmountToCents(price.amount);
  } catch {
    return null;
  }
  const variants = (node.variants?.edges ?? []).flatMap((edge) => {
    const variant = edge.node ? mapVariant(edge.node) : null;
    return variant ? [variant] : [];
  });
  return {
    id: node.id,
    handle: node.handle,
    title: node.title,
    description: node.description ?? "",
    productType: node.productType ?? "",
    tags: (node.tags ?? []).filter((tag) => typeof tag === "string"),
    availableForSale: Boolean(node.availableForSale),
    currency: price.currencyCode,
    priceCents,
    imageUrl: node.featuredImage?.url ?? null,
    variants,
  };
}

function mapVariant(node: GqlVariant): CatalogVariant | null {
  if (!node.id || !node.title || !node.price?.amount || !node.price.currencyCode) return null;
  let priceCents: number;
  try {
    priceCents = parseAmountToCents(node.price.amount);
  } catch {
    return null;
  }
  return {
    id: node.id,
    title: node.title,
    availableForSale: Boolean(node.availableForSale),
    currency: node.price.currencyCode,
    priceCents,
    options: (node.selectedOptions ?? []).flatMap((option) => {
      if (!option.name || !option.value) return [];
      return [{ name: option.name, value: option.value }];
    }),
  };
}
