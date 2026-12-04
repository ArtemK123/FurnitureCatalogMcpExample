import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { Catalog, CatalogProduct } from "../../src/catalog/types.js";
import { findFurniture, projectAdd, projectList, projectRemove, projectTotal, type ToolDeps } from "../../src/mcp/furniture.js";
import { ProjectAuthError } from "../../src/projects/auth.js";
import { createProjectStore } from "../../src/projects/store.js";

const chair = product("gid://example/chair", "sample-chair", "Sample Chair", 1_000);
const lamp = product("gid://example/lamp", "sample-lamp", "Sample Lamp", 250);

describe("project list", () => {
  it("SPEC-14 starts empty", () => {
    const deps = signedIn();
    assert.deepEqual(projectList(deps, "user-a"), { items: [] });
    assert.deepEqual(projectTotal(deps, "user-a"), { currency: "USD", amount: "0.00" });
  });

  it("SPEC-07 SPEC-08 SPEC-09 SPEC-10 SPEC-27 add, list, total, and remove", async () => {
    const deps = signedIn();
    const first = await projectAdd(deps, "user-a", { handle: "sample-chair" });
    const again = await projectAdd(deps, "user-a", { id: "gid://example/chair" });
    assert.equal(again.alreadyThere, true);
    await projectAdd(deps, "user-a", { handle: "sample-lamp" });

    const listed = projectList(deps, "user-a");
    const items = listed.items as Array<{ title: string; priceUsd: string }>;
    assert.deepEqual(
      items.map((item) => item.title),
      ["Sample Chair", "Sample Lamp"],
    );
    assert.equal(items.length, 2);
    assert.equal(first.alreadyThere, false);
    assert.deepEqual(projectTotal(deps, "user-a"), { currency: "USD", amount: "12.50" });

    await projectRemove(deps, "user-a", { handle: "sample-lamp" });
    assert.deepEqual(
      (projectList(deps, "user-a").items as Array<{ handle: string }>).map((item) => item.handle),
      ["sample-chair"],
    );
    assert.deepEqual(projectTotal(deps, "user-a"), { currency: "USD", amount: "10.00" });
  });

  it("SPEC-13 keeps a separate list per user id", async () => {
    const deps = signedIn();
    await projectAdd(deps, "user-a", { handle: "sample-chair" });
    assert.deepEqual(projectList(deps, "user-b"), { items: [] });
    assert.deepEqual(projectTotal(deps, "user-b"), { currency: "USD", amount: "0.00" });
  });

  it("SPEC-11 rejects a missing token", async () => {
    const deps = signedIn();
    await assert.rejects(
      () => projectAdd(deps, null, { handle: "sample-chair" }),
      (error: unknown) => error instanceof ProjectAuthError && error.code === "sign_in_required",
    );
    assert.throws(
      () => projectList(deps, null),
      (error: unknown) => error instanceof ProjectAuthError && /bearer token/i.test(error.message),
    );
    assert.throws(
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
    assert.throws(
      () => projectList(deps, "user-a"),
      (error: unknown) =>
        error instanceof ProjectAuthError &&
        error.code === "sign_in_not_configured" &&
        /not configured/i.test(error.message) &&
        /search still works/i.test(error.message),
    );
    const hits = await findFurniture(deps.catalog, { keyword: "chair" });
    assert.equal(hits[0]?.title, "Sample Chair");
  });
});

function signedIn(): ToolDeps {
  return {
    catalog: catalogOf([chair, lamp]),
    projects: createProjectStore(),
    signInConfigured: true,
  };
}

function catalogOf(products: CatalogProduct[]): Catalog {
  return {
    async search() {
      return products;
    },
    async getById(id) {
      return products.find((item) => item.id === id) ?? null;
    },
    async getByHandle(handle) {
      return products.find((item) => item.handle === handle) ?? null;
    },
  };
}

function product(id: string, handle: string, title: string, priceCents: number): CatalogProduct {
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
    variants: [],
  };
}
