import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { Catalog, CatalogProduct, CatalogVariant } from "../../src/catalog/types.js";
import { createMemoryDatabase } from "../../src/db/memory.js";
import { findFurniture, projectAdd, projectList, projectRemove, projectTotal, type ProjectActor, type ToolDeps } from "../../src/mcp/furniture.js";
import { ProjectAuthError } from "../../src/projects/auth.js";
import { createProjectStore, type ProjectRepository } from "../../src/projects/store.js";

const walnut = variant("gid://example/variant/walnut", "Walnut", 1_000, "Walnut");
const ash = variant("gid://example/variant/ash", "Ebonized Ash", 1_000, "Ebonized Ash");
const chair = product("gid://example/chair", "sample-chair", "Sample Chair", 1_000, [ash, walnut]);
const lamp = product("gid://example/lamp", "sample-lamp", "Sample Lamp", 250, []);
const actorA: ProjectActor = { userId: "user-a", login: "alpha" };
const actorB: ProjectActor = { userId: "user-b", login: "beta" };

describe("project list", () => {
  it("SPEC-14 starts empty", async () => {
    const deps = signedIn();
    assert.deepEqual(await projectList(deps, actorA), { userId: "user-a", login: "alpha", items: [] });
    assert.deepEqual(await projectTotal(deps, actorA), {
      userId: "user-a",
      login: "alpha",
      currency: "USD",
      amount: "0.00",
    });
  });

  it("SPEC-07 SPEC-08 SPEC-09 SPEC-10 SPEC-27 stores variant, quantity, and the snapshotted unit price", async () => {
    const deps = signedIn();
    const first = await projectAdd(deps, actorA, { handle: "sample-chair", variantId: walnut.id, quantity: 4 });
    assert.equal(first.alreadyThere, false);
    assert.equal(first.userId, "user-a");
    assert.equal(first.login, "alpha");
    const firstItem = first.item as Line;
    assert.equal(firstItem.variantId, walnut.id);
    assert.equal(firstItem.quantity, 4);
    assert.equal(firstItem.priceUsd, "10.00");
    assert.equal(firstItem.lineUsd, "40.00");
    assert.equal(firstItem.options[0]?.value, "Walnut");

    const again = await projectAdd(deps, actorA, { id: chair.id, variantId: walnut.id, quantity: 1 });
    assert.equal(again.alreadyThere, true);
    assert.equal((again.item as Line).quantity, 5);
    assert.equal((again.item as Line).priceUsd, "10.00");

    const otherFinish = await projectAdd(deps, actorA, { id: chair.id, variantId: ash.id });
    assert.equal(otherFinish.alreadyThere, false);
    assert.equal((otherFinish.item as Line).variantId, ash.id);

    const lampLine = await projectAdd(deps, actorA, { handle: "sample-lamp" });
    assert.equal((lampLine.item as Line).variantId, null);
    assert.equal((lampLine.item as Line).quantity, 1);

    const listed = await projectList(deps, actorA);
    const items = listed.items as Line[];
    assert.deepEqual(
      items.map((item) => item.variantId ?? item.handle),
      [walnut.id, ash.id, "sample-lamp"],
    );
    assert.deepEqual(await projectTotal(deps, actorA), {
      userId: "user-a",
      login: "alpha",
      currency: "USD",
      amount: "62.50",
    });

    await assert.rejects(
      () => projectRemove(deps, actorA, { id: chair.id }),
      /variant id/i,
    );
    await projectRemove(deps, actorA, { id: chair.id, variantId: walnut.id });
    assert.deepEqual(
      ((await projectList(deps, actorA)).items as Line[]).map((item) => item.variantId ?? item.handle),
      [ash.id, "sample-lamp"],
    );
    assert.equal((await projectTotal(deps, actorA)).amount, "12.50");

    await assert.rejects(() => projectAdd(deps, actorA, { id: chair.id, variantId: "missing" }), /not on this piece/i);
    await assert.rejects(() => projectAdd(deps, actorA, { id: chair.id, quantity: 0 }), /1 to 99/);
  });

  it("SPEC-13 SPEC-14 keeps a separate list per user id and a new store sees the rows", async () => {
    const database = createMemoryDatabase();
    const deps = signedIn(database.projects);
    await projectAdd(deps, actorA, { handle: "sample-chair", variantId: walnut.id, quantity: 4 });
    assert.deepEqual((await projectList(deps, actorB)).items, []);

    const reloaded: ToolDeps = { ...deps, projects: createProjectStore(database.projects) };
    const listed = await projectList(reloaded, actorA);
    const items = listed.items as Line[];
    assert.equal(items.length, 1);
    assert.equal(items[0]?.quantity, 4);
    assert.equal(items[0]?.variantId, walnut.id);
    assert.equal(items[0]?.priceUsd, "10.00");
    assert.deepEqual((await projectList(reloaded, actorB)).items, []);
    assert.equal((await projectTotal(reloaded, actorA)).amount, "40.00");
    assert.equal((await projectTotal(reloaded, actorB)).amount, "0.00");
  });

  it("SPEC-27 keeps the first unit price when the same line is added again", async () => {
    const store = createProjectStore(createMemoryDatabase().projects);
    const line = {
      id: chair.id,
      handle: chair.handle,
      title: chair.title,
      variantId: walnut.id,
      variantTitle: walnut.title,
      options: walnut.options,
      quantity: 1,
      priceCents: 1_000,
      imageUrl: chair.imageUrl,
    };
    await store.add(actorA.userId, line);
    const again = await store.add(actorA.userId, { ...line, priceCents: 5_000, quantity: 1 });
    assert.equal(again.alreadyThere, true);
    assert.equal(again.item.priceCents, 1_000);
    assert.equal(again.item.quantity, 2);
    assert.equal(await store.totalCents(actorA.userId), 2_000);
  });

  it("SPEC-11 rejects a missing token", async () => {
    const deps = signedIn();
    await assert.rejects(
      () => projectAdd(deps, null, { handle: "sample-chair" }),
      (error: unknown) => error instanceof ProjectAuthError && error.code === "sign_in_required",
    );
    await assert.rejects(
      () => projectList(deps, null),
      (error: unknown) => error instanceof ProjectAuthError && /bearer token/i.test(error.message),
    );
    await assert.rejects(
      () => projectTotal(deps, null),
      (error: unknown) => error instanceof ProjectAuthError && error.code === "sign_in_required",
    );
    await assert.rejects(
      () => projectRemove(deps, null, { handle: "sample-chair" }),
      (error: unknown) => error instanceof ProjectAuthError && error.code === "sign_in_required",
    );
  });

  it("SPEC-12 returns a configuration error when GitHub login is unset, and search still works", async () => {
    const deps: ToolDeps = { ...signedIn(), signInConfigured: false };
    await assert.rejects(
      () => projectList(deps, actorA),
      (error: unknown) =>
        error instanceof ProjectAuthError &&
        error.code === "sign_in_not_configured" &&
        /not configured/i.test(error.message) &&
        /search still works/i.test(error.message),
    );
    const hits = await findFurniture(deps.catalog, { keyword: "chair" });
    assert.equal(hits.items[0]?.title, "Sample Chair");
  });
});

type Line = {
  variantId: string | null;
  handle: string;
  quantity: number;
  priceUsd: string;
  lineUsd: string;
  options: Array<{ value: string }>;
};

function signedIn(repository?: ProjectRepository): ToolDeps {
  return {
    catalog: catalogOf([chair, lamp]),
    projects: createProjectStore(repository ?? createMemoryDatabase().projects),
    signInConfigured: true,
  };
}

function catalogOf(products: CatalogProduct[]): Catalog {
  return {
    async search() {
      return { products, hasNextPage: false, endCursor: null };
    },
    async getById(id) {
      return products.find((item) => item.id === id) ?? null;
    },
    async getByHandle(handle) {
      return products.find((item) => item.handle === handle) ?? null;
    },
  };
}

function product(
  id: string,
  handle: string,
  title: string,
  priceCents: number,
  variants: CatalogVariant[],
): CatalogProduct {
  return {
    id,
    handle,
    title,
    description: "Invented for the project-list test.",
    productType: "Sample",
    tags: [],
    availableForSale: true,
    currency: "USD",
    priceCents,
    imageUrl: "https://example.test/piece.jpg",
    variants,
  };
}

function variant(id: string, title: string, priceCents: number, finish: string): CatalogVariant {
  return {
    id,
    title,
    availableForSale: true,
    currency: "USD",
    priceCents,
    options: [{ name: "Wood Finish", value: finish }],
  };
}
