import { CatalogError } from "../catalog/client.js";
import { explainMatch, filterProducts, interpretBrief, type FindInput } from "../catalog/filter.js";
import { formatCents } from "../catalog/money.js";
import type { Catalog, CatalogProduct } from "../catalog/types.js";
import { ProjectAuthError, requireProjectUser } from "../projects/auth.js";
import type { ProjectStore } from "../projects/store.js";
import { ToolFailure } from "./failure.js";

export type ToolDeps = {
  catalog: Catalog;
  projects: ProjectStore;
  signInConfigured: boolean;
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

export async function findFurniture(catalog: Catalog, input: FindInput): Promise<FindHit[]> {
  const applied = interpretBrief(input);
  const hits = await catalog.search(applied.keyword || undefined);
  return filterProducts(hits, applied)
    .slice(0, applied.limit)
    .map((product) => ({
      id: product.id,
      handle: product.handle,
      title: product.title,
      priceUsd: formatCents(product.priceCents),
      currency: product.currency,
      available: product.availableForSale,
      imageUrl: product.imageUrl,
      reason: explainMatch(product, applied),
    }));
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
  userId: string | null,
  input: { id?: string; handle?: string },
): Promise<Record<string, unknown>> {
  const owner = requireProjectUser(userId, deps.signInConfigured);
  const product = await loadProduct(deps.catalog, input);
  if (product.currency !== "USD") throw new ToolFailure("This playground only totals USD prices.");
  const saved = deps.projects.add(owner, {
    id: product.id,
    handle: product.handle,
    title: product.title,
    priceCents: product.priceCents,
    imageUrl: product.imageUrl,
  });
  return { alreadyThere: saved.alreadyThere, item: publish(saved.item) };
}

export async function projectRemove(
  deps: ToolDeps,
  userId: string | null,
  input: { id?: string; handle?: string },
): Promise<Record<string, unknown>> {
  const owner = requireProjectUser(userId, deps.signInConfigured);
  if (!input.id && !input.handle) throw new ToolFailure("Pass a product id or a handle.");
  const removed = deps.projects.remove(owner, input);
  return { removed: publish(removed) };
}

export function projectList(deps: ToolDeps, userId: string | null): Record<string, unknown> {
  const owner = requireProjectUser(userId, deps.signInConfigured);
  return { items: deps.projects.list(owner).map(publish) };
}

export function projectTotal(deps: ToolDeps, userId: string | null): Record<string, unknown> {
  const owner = requireProjectUser(userId, deps.signInConfigured);
  return { currency: "USD", amount: formatCents(deps.projects.totalCents(owner)) };
}

export function toolFailureMessage(error: unknown): string | null {
  if (error instanceof ToolFailure || error instanceof CatalogError || error instanceof ProjectAuthError) {
    return error.message;
  }
  return null;
}

async function loadProduct(catalog: Catalog, input: { id?: string; handle?: string }): Promise<CatalogProduct> {
  if (!input.id && !input.handle) throw new ToolFailure("Pass a product id or a handle.");
  let product: CatalogProduct | null = null;
  if (input.id) product = await catalog.getById(input.id);
  if (!product && input.handle) product = await catalog.getByHandle(input.handle);
  if (!product) throw new ToolFailure("I could not find that piece in the catalog.");
  return product;
}

function publish(item: { id: string; handle: string; title: string; priceCents: number; imageUrl: string | null }) {
  return {
    id: item.id,
    handle: item.handle,
    title: item.title,
    priceUsd: formatCents(item.priceCents),
    imageUrl: item.imageUrl,
  };
}
