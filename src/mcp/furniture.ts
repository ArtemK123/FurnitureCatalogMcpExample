import { CatalogError } from "../catalog/client.js";
import { explainMatch, filterProducts, interpretBrief, type FindInput } from "../catalog/filter.js";
import { formatCents } from "../catalog/money.js";
import type { Catalog, CatalogProduct, CatalogVariant } from "../catalog/types.js";
import { ProjectAuthError, requireProjectUser } from "../projects/auth.js";
import { lineAmountCents, type ProjectItem, type ProjectStore } from "../projects/store.js";
import { ToolFailure } from "./failure.js";

export const SEARCH_PAGE_CAP = 8;

export type ToolDeps = {
  catalog: Catalog;
  projects: ProjectStore;
  signInConfigured: boolean;
};

export type ProjectActor = {
  userId: string;
  login: string | null;
};

export type FindHit = {
  id: string;
  handle: string;
  title: string;
  priceUsd: string;
  currency: string;
  available: boolean;
  imageUrl: string | null;
  reason: string;
};

export type FindResult = {
  items: FindHit[];
  total: number;
  truncated: boolean;
  withheld: boolean;
};

export async function findFurniture(catalog: Catalog, input: FindInput): Promise<FindResult> {
  const applied = interpretBrief(input);
  const matches: CatalogProduct[] = [];
  let after: string | undefined;
  let truncated = false;
  for (let page = 0; page < SEARCH_PAGE_CAP; page += 1) {
    const result = await catalog.search(applied.keyword || undefined, after);
    matches.push(...filterProducts(result.products, applied));
    if (!result.hasNextPage) {
      truncated = false;
      break;
    }
    if (!result.endCursor || page === SEARCH_PAGE_CAP - 1) {
      truncated = true;
      break;
    }
    after = result.endCursor;
  }
  const items = matches.slice(0, applied.limit).map((product) => ({
    id: product.id,
    handle: product.handle,
    title: product.title,
    priceUsd: formatCents(product.priceCents),
    currency: product.currency,
    available: product.availableForSale,
    imageUrl: product.imageUrl,
    reason: explainMatch(product, applied),
  }));
  return {
    items,
    total: matches.length,
    truncated,
    withheld: truncated || matches.length > items.length,
  };
}

export async function getFurniture(
  catalog: Catalog,
  input: { id?: string; handle?: string },
): Promise<Record<string, unknown>> {
  const product = await loadProduct(catalog, input);
  return {
    id: product.id,
    handle: product.handle,
    title: product.title,
    description: product.description,
    priceUsd: formatCents(product.priceCents),
    currency: product.currency,
    imageUrl: product.imageUrl,
    availableForSale: product.availableForSale,
    variants: product.variants.map((variant) => ({
      id: variant.id,
      title: variant.title,
      availableForSale: variant.availableForSale,
      priceUsd: formatCents(variant.priceCents),
      currency: variant.currency,
      options: variant.options,
    })),
  };
}

export async function projectAdd(
  deps: ToolDeps,
  actor: ProjectActor | null,
  input: { id?: string; handle?: string; variantId?: string; quantity?: number },
): Promise<Record<string, unknown>> {
  const owner = requireProjectUser(actor?.userId ?? null, deps.signInConfigured);
  const quantity = readQuantity(input.quantity);
  const product = await loadProduct(deps.catalog, input);
  if (product.currency !== "USD") throw new ToolFailure("This playground only totals USD prices.");
  const variant = chooseVariant(product, input.variantId?.trim() || undefined);
  const priceCents = variant?.priceCents ?? product.priceCents;
  const currency = variant?.currency ?? product.currency;
  if (currency !== "USD") throw new ToolFailure("This playground only totals USD prices.");
  const saved = await deps.projects.add(owner, {
    id: product.id,
    handle: product.handle,
    title: product.title,
    variantId: variant?.id ?? null,
    variantTitle: variant?.title ?? null,
    options: (variant?.options ?? []).map((option) => ({ name: option.name, value: option.value })),
    quantity,
    priceCents,
    imageUrl: product.imageUrl,
  });
  return { ...accountFields(owner, actor), alreadyThere: saved.alreadyThere, item: publish(saved.item) };
}

export async function projectRemove(
  deps: ToolDeps,
  actor: ProjectActor | null,
  input: { id?: string; handle?: string; variantId?: string },
): Promise<Record<string, unknown>> {
  const owner = requireProjectUser(actor?.userId ?? null, deps.signInConfigured);
  if (!input.id && !input.handle) throw new ToolFailure("Pass a product id or a handle.");
  const removed = await deps.projects.remove(owner, {
    ...(input.id ? { id: input.id } : {}),
    ...(input.handle ? { handle: input.handle } : {}),
    ...(input.variantId?.trim() ? { variantId: input.variantId.trim() } : {}),
  });
  return { ...accountFields(owner, actor), removed: publish(removed) };
}

export async function projectList(deps: ToolDeps, actor: ProjectActor | null): Promise<Record<string, unknown>> {
  const owner = requireProjectUser(actor?.userId ?? null, deps.signInConfigured);
  const items = await deps.projects.list(owner);
  return { ...accountFields(owner, actor), items: items.map(publish) };
}

export async function projectTotal(deps: ToolDeps, actor: ProjectActor | null): Promise<Record<string, unknown>> {
  const owner = requireProjectUser(actor?.userId ?? null, deps.signInConfigured);
  return {
    ...accountFields(owner, actor),
    currency: "USD",
    amount: formatCents(await deps.projects.totalCents(owner)),
  };
}

export function toolFailureMessage(error: unknown): string | null {
  if (error instanceof ToolFailure || error instanceof CatalogError || error instanceof ProjectAuthError) {
    return error.message;
  }
  return null;
}

function accountFields(userId: string, actor: ProjectActor | null): { userId: string; login: string | null } {
  return { userId, login: actor?.login ?? null };
}

async function loadProduct(catalog: Catalog, input: { id?: string; handle?: string }): Promise<CatalogProduct> {
  if (!input.id && !input.handle) throw new ToolFailure("Pass a product id or a handle.");
  let product: CatalogProduct | null = null;
  if (input.id) product = await catalog.getById(input.id);
  if (!product && input.handle) product = await catalog.getByHandle(input.handle);
  if (!product) throw new ToolFailure("I could not find that piece in the catalog.");
  return product;
}

function chooseVariant(product: CatalogProduct, variantId: string | undefined): CatalogVariant | null {
  if (variantId) {
    const found = product.variants.find((variant) => variant.id === variantId);
    if (!found) throw new ToolFailure("That variant is not on this piece.");
    return found;
  }
  const priced = product.variants.filter((variant) => variant.currency === "USD");
  if (priced.length === 0) return null;
  const ranked = [...priced].sort((left, right) => left.priceCents - right.priceCents || left.id.localeCompare(right.id));
  return ranked[0] ?? null;
}

function readQuantity(quantity: number | undefined): number {
  if (quantity == null) return 1;
  if (!Number.isInteger(quantity) || quantity < 1 || quantity > 99) {
    throw new ToolFailure("Quantity must be a whole number from 1 to 99.");
  }
  return quantity;
}

function publish(item: ProjectItem) {
  return {
    id: item.id,
    handle: item.handle,
    title: item.title,
    variantId: item.variantId,
    variantTitle: item.variantTitle,
    options: item.options,
    quantity: item.quantity,
    priceUsd: formatCents(item.priceCents),
    lineUsd: formatCents(lineAmountCents(item.priceCents, item.quantity)),
    imageUrl: item.imageUrl,
  };
}
