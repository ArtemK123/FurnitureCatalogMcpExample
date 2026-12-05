import { createMcpExpressApp } from "@modelcontextprotocol/sdk/server/express.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import type { AuthInfo } from "@modelcontextprotocol/sdk/server/auth/types.js";
import express, { type Express, type Request, type Response } from "express";
import type { IncomingMessage } from "node:http";
import type { AppConfig } from "../config.js";
import type { Catalog } from "../catalog/types.js";
import type { ProjectStore } from "../projects/store.js";
import { mountOAuth } from "../auth/routes.js";
import type { AuthService } from "../auth/service.js";
import { createFurnitureServer } from "../mcp/server.js";
import { decideMcpAccess, wwwAuthenticate } from "./access.js";
import { clientAddress } from "./client-address.js";
import {
  createFixedWindowLimiter,
  MCP_LIMIT,
  MCP_WINDOW_MS,
  REGISTER_LIMIT,
  REGISTER_WINDOW_MS,
  type RateLimiter,
} from "./rate-limit.js";

export type AppDeps = {
  config: AppConfig;
  catalog: Catalog;
  projects: ProjectStore;
  auth: AuthService;
  limits?: {
    register?: RateLimiter;
    mcp?: RateLimiter;
  };
};

export function createApp(deps: AppDeps): Express {
  const app = createMcpExpressApp({
    host: deps.config.host,
    allowedHosts: allowedHostnames(deps.config),
  });
  app.disable("x-powered-by");
  app.use(express.urlencoded({ extended: false, limit: "32kb" }));
  app.use((req, res, next) => {
    res.setHeader("Access-Control-Allow-Origin", "*");
    res.setHeader("Access-Control-Allow-Methods", "GET, POST, DELETE, OPTIONS");
    res.setHeader(
      "Access-Control-Allow-Headers",
      "Authorization, Content-Type, MCP-Protocol-Version, Mcp-Session-Id, Last-Event-ID",
    );
    res.setHeader("Access-Control-Expose-Headers", "WWW-Authenticate, Mcp-Session-Id");
    if (req.method === "OPTIONS") {
      res.status(204).end();
      return;
    }
    next();
  });

  const registerLimiter = deps.limits?.register ?? createFixedWindowLimiter(REGISTER_LIMIT, REGISTER_WINDOW_MS);
  const mcpLimiter = deps.limits?.mcp ?? createFixedWindowLimiter(MCP_LIMIT, MCP_WINDOW_MS);
  app.use((req, res, next) => {
    const limited =
      (req.method === "POST" && req.path === "/oauth/register" && !registerLimiter.allow(clientKey(req))) ||
      (req.method === "POST" && req.path === "/mcp" && !mcpLimiter.allow(clientKey(req)));
    if (limited) {
      res.status(429).json({
        error: "too_many_requests",
        error_description: "Slow down and try again.",
      });
      return;
    }
    next();
  });

  function clientKey(req: Request): string {
    return clientAddress(req, deps.config.trustCaddyForwardedFor);
  }

  app.get("/health", (_req, res) => {
    res.json({
      ok: true,
      signInConfigured: deps.config.signInConfigured,
      revision: deps.config.revision,
    });
  });
  app.get("/", (_req, res) => {
    res
      .type("text/plain")
      .send("Furniture catalog MCP playground.\nPOST /mcp\nGET /health\n");
  });

  mountOAuth(app, deps.config, deps.auth);
  app.post("/mcp", (req, res) => {
    void handleMcp(req, res, deps);
  });
  app.get("/mcp", (_req, res) => methodNotAllowed(res));
  app.delete("/mcp", (_req, res) => methodNotAllowed(res));
  return app;
}

export function allowedHostnames(config: AppConfig): string[] {
  const hosts = new Set<string>(["localhost", "127.0.0.1"]);
  try {
    hosts.add(new URL(config.publicBaseUrl).hostname);
  } catch {
    // PUBLIC_BASE_URL is checked when the config is loaded.
  }
  for (const extra of config.extraHosts) hosts.add(extra);
  return [...hosts];
}

async function handleMcp(req: Request, res: Response, deps: AppDeps): Promise<void> {
  try {
    const header = req.header("authorization") ?? undefined;
    const decision = await decideMcpAccess({
      authorizationHeader: header,
      body: req.body,
      signInConfigured: deps.config.signInConfigured,
      verify: (token) => deps.auth.verifyAccessToken(token),
    });
    if (!decision.ok) {
      res.setHeader("WWW-Authenticate", wwwAuthenticate(deps.config.publicBaseUrl));
      res.status(401).json({ error: decision.error, error_description: decision.description });
      return;
    }

    const server = createFurnitureServer(deps);
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined });
    let closed = false;
    const close = () => {
      if (closed) return;
      closed = true;
      void transport.close();
      void server.close();
    };
    res.on("close", close);
    await server.connect(transport);
    if (decision.auth) {
      (req as IncomingMessage & { auth?: AuthInfo }).auth = decision.auth;
    }
    await transport.handleRequest(req, res, req.body);
  } catch (error) {
    console.error("mcp request failed", error instanceof Error ? error.message : "unknown");
    if (!res.headersSent) {
      res.status(500).json({
        jsonrpc: "2.0",
        error: { code: -32603, message: "Internal server error" },
        id: null,
      });
    }
  }
}

function methodNotAllowed(res: Response): void {
  res.status(405).json({
    jsonrpc: "2.0",
    error: { code: -32000, message: "Method not allowed." },
    id: null,
  });
}
