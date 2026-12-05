import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { Catalog, CatalogProduct } from "../../src/catalog/types.js";
import { createMemoryDatabase } from "../../src/db/memory.js";
import { findFurniture, getFurniture, projectAdd, projectList, projectRemove, projectTotal } from "../../src/mcp/furniture.js";
import {
  findFurnitureOutput,
  getFurnitureInput,
  getFurnitureOutput,
  idOrHandleMessage,
  projectAddOutput,
  projectListOutput,
  projectRemoveInput,
  projectRemoveOutput,
  projectTotalOutput,
} from "../../src/mcp/schemas.js";
import { createProjectStore } from "../../src/projects/store.js";

const lamp: CatalogProduct = {
  id: "gid://example/lamp",
  handle: "sample-lamp",
  title: "Sample Lamp",
  description: "A lamp for the schema test.",
  productType: "Lighting",
  tags: ["lamp"],
  availableForSale: true,
  currency: "USD",
  priceCents: 2_500,
  imageUrl: null,
  variants: [],
};

describe("tool schemas", () => {
  it("rejects get_furniture and project_remove when both id and handle are missing", () => {
    const missing = getFurnitureInput.safeParse({});
    assert.equal(missing.success, false);
    if (!missing.success) assert.match(missing.error.issues.map((issue) => issue.message).join(" "), new RegExp(idOrHandleMessage));
    const removed = projectRemoveInput.safeParse({});
    assert.equal(removed.success, false);
    assert.equal(getFurnitureInput.safeParse({ id: lamp.id }).success, true);
    assert.equal(projectRemoveInput.safeParse({ handle: lamp.handle }).success, true);
    assert.equal(getFurnitureInput.safeParse({ handle: lamp.handle }).success, true);
  });

  it("matches the objects the handlers return", async () => {
    const catalog: Catalog = {
      async search() {
        return { products: [lamp], hasNextPage: false, endCursor: null };
      },
      async getById(id) {
        return id === lamp.id ? lamp : null;
      },
      async getByHandle(handle) {
        return handle === lamp.handle ? lamp : null;
      },
    };
    const projects = createProjectStore(createMemoryDatabase().projects);
    const deps = { catalog, projects, signInConfigured: true };
    const actor = { userId: "user-a", login: null as string | null };
    assert.equal(findFurnitureOutput.safeParse(await findFurniture(catalog, { keyword: "lamp" })).success, true);
    assert.equal(getFurnitureOutput.safeParse(await getFurniture(catalog, { handle: lamp.handle })).success, true);
    assert.equal(projectAddOutput.safeParse(await projectAdd(deps, actor, { id: lamp.id, quantity: 2 })).success, true);
    assert.equal(projectListOutput.safeParse(await projectList(deps, actor)).success, true);
    assert.equal(projectTotalOutput.safeParse(await projectTotal(deps, actor)).success, true);
    assert.equal(projectRemoveOutput.safeParse(await projectRemove(deps, actor, { handle: lamp.handle })).success, true);
  });
});
