import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:net";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, before, describe, it } from "node:test";
import type { Server } from "node:http";
import { signAccessToken } from "../../src/auth/jwt.js";
import { createAuthService } from "../../src/auth/service.js";
import type { Catalog, CatalogProduct } from "../../src/catalog/types.js";
import { loadConfig, mcpResource } from "../../src/config.js";
import { createApp } from "../../src/http/app.js";
import { createProjectStore } from "../../src/projects/store.js";

const chair: CatalogProduct = {
  id: "gid://example/chair",
  handle: "sample-chair",
  title: "Sample Chair",
  description: "Invented for the HTTP test.",
  productType: "Sample",
  tags: ["chair"],
  availableForSale: true,
  currency: "USD",
  priceCents: 22_900,
  imageUrl: null,
  variants: [
    {
      id: "gid://example/variant/walnut",
      title: "Walnut",
      availableForSale: true,
      currency: "USD",
      priceCents: 22_900,
      options: [{ name: "Wood Finish", value: "Walnut" }],
    },
  ],
};

describe("HTTP project lists", () => {
  let baseUrl = "";
  let stop = async () => {};
  let storePath = "";
  let tokenA = "";
  let tokenB = "";

  before(async () => {
    const port = await freePort();
    baseUrl = `http://127.0.0.1:${port}`;
    const dir = mkdtempSync(path.join(tmpdir(), "furniture-http-"));
    storePath = path.join(dir, "projects.json");
    const config = loadConfig({
      PORT: String(port),
      HOST: "127.0.0.1",
      PUBLIC_BASE_URL: baseUrl,
      GITHUB_CLIENT_ID: "http-test-client",
      GITHUB_CLIENT_SECRET: "http-test-secret",
      JWT_SECRET: "http-test-jwt-secret",
      GIT_SHA: "http-test-revision",
      PROJECT_STORE_PATH: storePath,
    });
    const app = createApp({
      config,
      catalog: catalogOf([chair]),
      projects: createProjectStore(storePath),
      auth: createAuthService(config),
    });
    const server = await listen(app, port);
    stop = async () => {
      await new Promise<void>((resolve, reject) => {
        server.close((error) => (error ? reject(error) : resolve()));
      });
      rmSync(dir, { recursive: true, force: true });
    };
    tokenA = await signAccessToken({
      secret: config.jwtSecret,
      issuer: config.publicBaseUrl,
      audience: mcpResource(config.publicBaseUrl),
      subject: "111",
      clientId: "http-test",
      login: "alpha",
      ttlSeconds: 900,
    });
    tokenB = await signAccessToken({
      secret: config.jwtSecret,
      issuer: config.publicBaseUrl,
      audience: mcpResource(config.publicBaseUrl),
      subject: "222",
      clientId: "http-test",
      login: "beta",
      ttlSeconds: 900,
    });
  });

  after(async () => {
    await stop();
  });

  it("SPEC-22 reports the revision and the login flag", async () => {
    const response = await fetch(new URL("/health", baseUrl));
    assert.equal(response.status, 200);
    const body = (await response.json()) as { ok?: boolean; signInConfigured?: boolean; revision?: string };
    assert.equal(body.ok, true);
    assert.equal(body.signInConfigured, true);
    assert.equal(body.revision, "http-test-revision");
  });

  it("SPEC-11 SPEC-15 challenges project tools with scope and still searches without a token", async () => {
    const open = await postMcp(baseUrl, {
      jsonrpc: "2.0",
      id: 1,
      method: "tools/call",
      params: { name: "find_furniture", arguments: { keyword: "chair", limit: 1 } },
    });
    assert.equal(open.status, 200);

    const denied = await postMcp(baseUrl, {
      jsonrpc: "2.0",
      id: 2,
      method: "tools/call",
      params: { name: "project_list", arguments: {} },
    });
    assert.equal(denied.status, 401);
    assert.match(denied.wwwAuthenticate, /scope="projects"/);
    assert.match(denied.wwwAuthenticate, /resource_metadata=/);
    const body = denied.body as { error?: string };
    assert.equal(body.error, "sign_in_required");
  });

  it("SPEC-13 one login lists that GitHub id and leaves the other list empty", async () => {
    const added = await toolJson<{
      userId: string;
      login: string;
      alreadyThere: boolean;
      item: { quantity: number; variantId: string | null; priceUsd: string; lineUsd: string };
    }>(baseUrl, "project_add", { id: chair.id, variantId: chair.variants[0]?.id, quantity: 4 }, tokenA);
    assert.equal(added.userId, "111");
    assert.equal(added.login, "alpha");
    assert.equal(added.alreadyThere, false);
    assert.equal(added.item.quantity, 4);
    assert.equal(added.item.variantId, "gid://example/variant/walnut");
    assert.equal(added.item.priceUsd, "229.00");
    assert.equal(added.item.lineUsd, "916.00");

    const other = await toolJson<{ userId: string; login: string; items: unknown[] }>(
      baseUrl,
      "project_list",
      {},
      tokenB,
    );
    assert.equal(other.userId, "222");
    assert.equal(other.login, "beta");
    assert.deepEqual(other.items, []);

    const mine = await toolJson<{ userId: string; items: Array<{ quantity: number }> }>(
      baseUrl,
      "project_list",
      {},
      tokenA,
    );
    assert.equal(mine.userId, "111");
    assert.equal(mine.items.length, 1);
    assert.equal(mine.items[0]?.quantity, 4);

    const reloaded = createProjectStore(storePath);
    assert.equal(reloaded.list("111")[0]?.quantity, 4);
    assert.deepEqual(reloaded.list("222"), []);
    assert.equal(reloaded.totalCents("111"), 91_600);
  });
});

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

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = createServer();
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      const port = address && typeof address === "object" ? address.port : 0;
      server.close(() => resolve(port));
    });
  });
}

function listen(app: { listen: (port: number, host: string) => Server }, port: number): Promise<Server> {
  const server = app.listen(port, "127.0.0.1");
  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.once("listening", () => {
      const address = server.address() as AddressInfo | null;
      if (!address || address.port !== port) {
        reject(new Error("test server did not bind the expected port"));
        return;
      }
      resolve(server);
    });
  });
}

async function toolJson<T>(baseUrl: string, name: string, args: Record<string, unknown>, token: string): Promise<T> {
  const response = await postMcp(
    baseUrl,
    { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } },
    token,
  );
  assert.equal(response.status, 200, JSON.stringify(response.body));
  const body = response.body as { result?: { isError?: boolean; content?: Array<{ text?: string }> } };
  assert.notEqual(body.result?.isError, true, body.result?.content?.[0]?.text);
  return JSON.parse(body.result?.content?.[0]?.text ?? "{}") as T;
}

async function postMcp(
  baseUrl: string,
  message: unknown,
  token?: string,
): Promise<{ status: number; body: unknown; wwwAuthenticate: string }> {
  const headers: Record<string, string> = {
    accept: "application/json, text/event-stream",
    "content-type": "application/json",
  };
  if (token) headers.authorization = `Bearer ${token}`;
  const response = await fetch(new URL("/mcp", baseUrl), {
    method: "POST",
    headers,
    body: JSON.stringify(message),
  });
  const text = await response.text();
  const contentType = response.headers.get("content-type") ?? "";
  let body: unknown = null;
  if (text) {
    if (contentType.includes("text/event-stream")) {
      const payloads = text
        .split(/\r?\n/)
        .filter((line) => line.startsWith("data:"))
        .map((line) => line.slice(5).trim())
        .filter(Boolean)
        .map((line) => JSON.parse(line) as unknown);
      body =
        payloads.find((item) => !!item && typeof item === "object" && ("result" in item || "error" in item)) ??
        payloads.at(-1) ??
        null;
    } else {
      body = JSON.parse(text) as unknown;
    }
  }
  return { status: response.status, body, wwwAuthenticate: response.headers.get("www-authenticate") ?? "" };
}
