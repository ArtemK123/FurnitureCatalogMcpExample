import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { CATALOG_QUERIES } from "../../src/catalog/queries.js";
import { formatCents, parseAmountToCents } from "../../src/catalog/money.js";
import { interpretBrief } from "../../src/catalog/filter.js";
import { findFurniture, getFurniture } from "../../src/mcp/furniture.js";
import type { Catalog, CatalogProduct } from "../../src/catalog/types.js";

describe("catalog tools", () => {
  it("SPEC-23 formats USD amounts as decimals", () => {
    assert.equal(formatCents(parseAmountToCents("10.0")), "10.00");
    assert.equal(formatCents(parseAmountToCents("229.5")), "229.50");
  });

  it("SPEC-02 reads a brief for keywords and a max price", () => {
    const applied = interpretBrief({ brief: "oak chair under 400" });
    assert.equal(applied.keyword, "oak chair");
    assert.equal(applied.maxPrice, 400);
  });

  it("SPEC-03 filters max price on the search hits", async () => {
    const catalog = fakeCatalog([
      piece({ id: "gid://example/1", handle: "cheap-chair", title: "Sample Oak Chair", priceCents: 12_000 }),
      piece({ id: "gid://example/2", handle: "dear-sofa", title: "Sample Wool Sofa", priceCents: 180_000 }),
    ]);
    const hits = await findFurniture(catalog, { keyword: "sample", maxPrice: 500 });
    assert.deepEqual(
      hits.map((hit) => hit.title),
      ["Sample Oak Chair"],
    );
    assert.equal(hits[0]?.priceUsd, "120.00");
    assert.match(hits[0]?.reason ?? "", /within 500 USD/);
  });

  it("SPEC-03 applies category and availability on the hits", async () => {
    const catalog = fakeCatalog([
      piece({ title: "Sample Oak Chair", tags: ["dining chairs"], availableForSale: true }),
      piece({
        id: "gid://example/2",
        handle: "sold-lamp",
        title: "Sample Floor Lamp",
        tags: ["floor lamps"],
        availableForSale: false,
      }),
    ]);
    const hits = await findFurniture(catalog, { category: "dining chairs", availableOnly: true });
    assert.deepEqual(
      hits.map((hit) => hit.handle),
      ["sample-oak-chair"],
    );
  });

  it("SPEC-04 keeps keyword matches when the catalog search is loose", async () => {
    const catalog = fakeCatalog([
      piece({ title: "Sample Oak Chair", tags: ["dining chairs"] }),
      piece({
        id: "gid://example/2",
        handle: "wool-sofa",
        title: "Sample Wool Sofa",
        description: "A sofa I invented for this test.",
        tags: ["sofas"],
      }),
    ]);
    const hits = await findFurniture(catalog, { keyword: "chair" });
    assert.deepEqual(
      hits.map((hit) => hit.title),
      ["Sample Oak Chair"],
    );
    assert.match(hits[0]?.reason ?? "", /Matches "chair"/);
  });

  it("SPEC-05 returns one piece by handle", async () => {
    const catalog = fakeCatalog([piece({})]);
    const detail = await getFurniture(catalog, { handle: "sample-oak-chair" });
    assert.equal(detail.title, "Sample Oak Chair");
    assert.equal(detail.priceUsd, "120.00");
    assert.equal(detail.availableForSale, true);
    const variants = detail.variants as Array<{ options: Array<{ name: string; value: string }> }>;
    assert.equal(variants[0]?.options[0]?.name, "Wood Finish");
    assert.equal(variants[0]?.options[0]?.value, "Walnut");
  });

  it("SPEC-06 errors when the piece is missing or the id is absent", async () => {
    const catalog = fakeCatalog([piece({})]);
    await assert.rejects(() => getFurniture(catalog, { handle: "missing" }), /could not find/i);
    await assert.rejects(() => getFurniture(catalog, {}), /id or a handle/i);
  });

  it("SPEC-15 find and get do not take a user", async () => {
    const catalog = fakeCatalog([piece({})]);
    const hits = await findFurniture(catalog, { keyword: "oak" });
    assert.equal(hits.length, 1);
    const detail = await getFurniture(catalog, { id: "gid://example/1" });
    assert.equal(detail.handle, "sample-oak-chair");
  });

  it("SPEC-24 does not mention cart or checkout in the catalog queries", () => {
    for (const query of CATALOG_QUERIES) {
      assert.equal(/cart|checkout/i.test(query), false);
    }
  });
});

function piece(overrides: Partial<CatalogProduct>): CatalogProduct {
  return {
    id: "gid://example/1",
    handle: "sample-oak-chair",
    title: "Sample Oak Chair",
    description: "A chair I invented for this test.",
    productType: "Sample Room",
    tags: ["dining chairs"],
    availableForSale: true,
    currency: "USD",
    priceCents: 12_000,
    imageUrl: "https://example.test/chair.jpg",
    variants: [
      {
        id: "gid://example/variant/1",
        title: "Walnut",
        availableForSale: true,
        currency: "USD",
        priceCents: 12_000,
        options: [{ name: "Wood Finish", value: "Walnut" }],
      },
    ],
    ...overrides,
  };
}

function fakeCatalog(products: CatalogProduct[]): Catalog {
  return {
    async search() {
      return products;
    },
    async getById(id) {
      return products.find((product) => product.id === id) ?? null;
    },
    async getByHandle(handle) {
      return products.find((product) => product.handle === handle) ?? null;
    },
  };
}
