import assert from "node:assert/strict";
import { createServer } from "node:net";
import type { AddressInfo } from "node:net";
import type { Server } from "node:http";
import { describe, it } from "node:test";
import type { Request } from "express";
import { createAuthService } from "../../src/auth/service.js";
import type { Catalog } from "../../src/catalog/types.js";
import { loadConfig } from "../../src/config.js";
import { createMemoryDatabase } from "../../src/db/memory.js";
import { clientAddress } from "../../src/http/client-address.js";
import { createApp } from "../../src/http/app.js";
import {
  createFixedWindowLimiter,
  MCP_LIMIT,
  MCP_WINDOW_MS,
  REGISTER_LIMIT,
  REGISTER_WINDOW_MS,
} from "../../src/http/rate-limit.js";
import { createProjectStore } from "../../src/projects/store.js";

describe("rate limits", () => {
  it("counts inside a window and resets when the window ends", () => {
    assert.equal(REGISTER_LIMIT, 30);
    assert.equal(REGISTER_WINDOW_MS, 10 * 60_000);
    assert.equal(MCP_LIMIT, 300);
    assert.equal(MCP_WINDOW_MS, 60_000);
    const limiter = createFixedWindowLimiter(2, 1_000);
    assert.equal(limiter.allow("a", 0), true);
    assert.equal(limiter.allow("a", 10), true);
    assert.equal(limiter.allow("a", 20), false);
    assert.equal(limiter.allow("b", 20), true);
    assert.equal(limiter.allow("a", 1_000), true);
  });

  it("trusts X-Forwarded-For only when Caddy is the proxy", () => {
    const req = {
      socket: { remoteAddress: "::ffff:127.0.0.1" },
      header(name: string) {
        if (name.toLowerCase() === "x-forwarded-for") return "203.0.113.4, 198.51.100.8";
        return undefined;
      },
    } as Request;
    assert.equal(clientAddress(req, false), "127.0.0.1");
    assert.equal(clientAddress(req, true), "198.51.100.8");
    const direct = { socket: { remoteAddress: "203.0.113.9" }, header: () => undefined } as unknown as Request;
    assert.equal(clientAddress(direct, false), "203.0.113.9");
  });

  it("answers 429 with a short JSON body", async () => {
    const port = await freePort();
    const baseUrl = `http://127.0.0.1:${port}`;
    const config = loadConfig({
      PORT: String(port),
      HOST: "127.0.0.1",
      PUBLIC_BASE_URL: baseUrl,
      JWT_SECRET: "rate-limit-jwt-secret",
    });
    const database = createMemoryDatabase();
    const app = createApp({
      config,
      catalog: emptyCatalog(),
      projects: createProjectStore(database.projects),
      auth: createAuthService(config),
      limits: {
        register: createFixedWindowLimiter(1, 60_000),
        mcp: createFixedWindowLimiter(1, 60_000),
      },
    });
    const server = await listen(app, port);
    try {
      const registration = {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          redirect_uris: ["http://127.0.0.1:9/cb"],
          token_endpoint_auth_method: "none",
        }),
      };
      const first = await fetch(new URL("/oauth/register", baseUrl), registration);
      assert.equal(first.status, 201);
      const second = await fetch(new URL("/oauth/register", baseUrl), registration);
      assert.equal(second.status, 429);
      const body = (await second.json()) as { error?: string; error_description?: string };
      assert.equal(body.error, "too_many_requests");
      assert.equal(typeof body.error_description, "string");

      const mcp = {
        method: "POST",
        headers: { "content-type": "application/json", accept: "application/json, text/event-stream" },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: {} }),
      };
      const opened = await fetch(new URL("/mcp", baseUrl), mcp);
      assert.notEqual(opened.status, 429);
      const limited = await fetch(new URL("/mcp", baseUrl), mcp);
      assert.equal(limited.status, 429);
    } finally {
      await new Promise<void>((resolve, reject) => {
        server.close((error) => (error ? reject(error) : resolve()));
      });
    }
  });
});

function emptyCatalog(): Catalog {
  return {
    async search() {
      return { products: [], hasNextPage: false, endCursor: null };
    },
    async getById() {
      return null;
    },
    async getByHandle() {
      return null;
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
