import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { HavenCatalog } from "../../src/catalog/client.js";
import { CATALOG_QUERIES, SEARCH_WITH_KEYWORD } from "../../src/catalog/queries.js";
import { formatCents, parseAmountToCents } from "../../src/catalog/money.js";
import { interpretBrief } from "../../src/catalog/filter.js";
import { findFurniture, getFurniture, SEARCH_PAGE_CAP } from "../../src/mcp/furniture.js";
import type { Catalog, CatalogProduct, CatalogSearchPage } from "../../src/catalog/types.js";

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
      hits.items.map((hit) => hit.title),
      ["Sample Oak Chair"],
    );
    assert.equal(hits.items[0]?.priceUsd, "120.00");
    assert.match(hits.items[0]?.reason ?? "", /within 500 USD/);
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
      hits.items.map((hit) => hit.handle),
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
      hits.items.map((hit) => hit.title),
      ["Sample Oak Chair"],
    );
    assert.match(hits.items[0]?.reason ?? "", /Matches "chair"/);
  });

  it("SPEC-29 walks later pages and says when matches were withheld", async () => {
    let calls = 0;
    const sofa = piece({
      id: "gid://example/sofa",
      handle: "wool-sofa",
      title: "Sample Wool Sofa",
      description: "A sofa invented for this test.",
      productType: "Sofas",
      tags: ["sofas"],
    });
    const chair = piece({ title: "Sample Oak Chair" });
    const catalog: Catalog = {
      async search() {
        calls += 1;
        if (calls === 1) return page([sofa], true, "page-2");
        return page([chair], false, null);
      },
      async getById() {
        return null;
      },
      async getByHandle() {
        return null;
      },
    };
    const found = await findFurniture(catalog, { keyword: "chair" });
    assert.equal(calls, 2);
    assert.deepEqual(
      found.items.map((hit) => hit.title),
      ["Sample Oak Chair"],
    );
    assert.equal(found.total, 1);
    assert.equal(found.truncated, false);
    assert.equal(found.withheld, false);

    const many = fakeCatalog(
      Array.from({ length: 10 }, (_, index) =>
        piece({
          id: `gid://example/${index}`,
          handle: `chair-${index}`,
          title: `Sample Chair ${index}`,
        }),
      ),
    );
    const limited = await findFurniture(many, { keyword: "chair", limit: 3 });
    assert.equal(limited.items.length, 3);
    assert.equal(limited.total, 10);
    assert.equal(limited.truncated, false);
    assert.equal(limited.withheld, true);

    let capped = 0;
    const endless: Catalog = {
      async search() {
        capped += 1;
        return page([], true, `cursor-${capped}`);
      },
      async getById() {
        return null;
      },
      async getByHandle() {
        return null;
      },
    };
    const stopped = await findFurniture(endless, { keyword: "chair" });
    assert.equal(capped, SEARCH_PAGE_CAP);
    assert.equal(stopped.truncated, true);
    assert.equal(stopped.withheld, true);
    assert.equal(stopped.total, 0);
  });

  it("SPEC-29 reads pageInfo from the catalog client and keeps filters out of the query", async () => {
    assert.match(SEARCH_WITH_KEYWORD, /pageInfo/);
    assert.match(SEARCH_WITH_KEYWORD, /\$after/);
    assert.match(SEARCH_WITH_KEYWORD, /query: \$q/);
    assert.equal(/products\([^)]*available/i.test(SEARCH_WITH_KEYWORD), false);

    const original = globalThis.fetch;
    const bodies: string[] = [];
    globalThis.fetch = async (_url, init) => {
      bodies.push(String(init?.body ?? ""));
      const second = bodies.length > 1;
      return Response.json({
        data: {
          products: {
            pageInfo: { hasNextPage: !second, endCursor: second ? null : "cursor-2" },
            edges: [
              {
                node: gqlProduct(
                  second ? "gid://shopify/Product/2" : "gid://shopify/Product/1",
                  second ? "second-chair" : "first-sofa",
                  second ? "Second Chair" : "First Sofa",
                  second ? "Chairs" : "Sofas",
                ),
              },
            ],
          },
        },
      });
    };
    try {
      const catalog = new HavenCatalog("https://catalog.test/api");
      const result = await findFurniture(catalog, { keyword: "chair" });
      assert.deepEqual(
        result.items.map((item) => item.title),
        ["Second Chair"],
      );
      assert.equal(result.total, 1);
      assert.equal(result.truncated, false);
      assert.equal(bodies.length, 2);
      assert.match(bodies[1] ?? "", /cursor-2/);
    } finally {
      globalThis.fetch = original;
    }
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
    assert.equal(hits.items.length, 1);
    const detail = await getFurniture(catalog, { id: "gid://example/1" });
    assert.equal(detail.handle, "sample-oak-chair");
  });

  it("SPEC-24 does not mention cart or checkout in the catalog queries", () => {
    for (const query of CATALOG_QUERIES) {
      assert.equal(/cart|checkout/i.test(query), false);
    }
  });
});

function page(products: CatalogProduct[], hasNextPage: boolean, endCursor: string | null): CatalogSearchPage {
  return { products, hasNextPage, endCursor };
}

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
      return page(products, false, null);
    },
    async getById(id) {
      return products.find((product) => product.id === id) ?? null;
    },
    async getByHandle(handle) {
      return products.find((product) => product.handle === handle) ?? null;
    },
  };
}

function gqlProduct(id: string, handle: string, title: string, productType: string) {
  return {
    id,
    handle,
    title,
    description: title,
    productType,
    tags: title.toLowerCase().includes("chair") ? ["chair"] : ["sofa"],
    availableForSale: true,
    priceRange: { minVariantPrice: { amount: "10.00", currencyCode: "USD" } },
    featuredImage: { url: "https://example.test/p.jpg" },
    variants: { edges: [] },
  };
}
