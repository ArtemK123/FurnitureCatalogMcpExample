import type { Express, Request } from "express";
import type { AppConfig } from "../config.js";
import { authorizationServerMetadata, protectedResourceMetadata } from "./metadata.js";
import { exchangeGithubCode, githubCallbackUrl } from "./github.js";
import type { AuthService } from "./service.js";

export function mountOAuth(app: Express, config: AppConfig, auth: AuthService): void {
  app.get("/.well-known/oauth-protected-resource", (_req, res) => {
    res.json(protectedResourceMetadata(config.publicBaseUrl));
  });
  app.get("/.well-known/oauth-protected-resource/mcp", (_req, res) => {
    res.json(protectedResourceMetadata(config.publicBaseUrl));
  });
  app.get("/.well-known/oauth-authorization-server", (_req, res) => {
    res.json(authorizationServerMetadata(config.publicBaseUrl));
  });

  app.post("/oauth/register", (req, res) => {
    const result = auth.register(req.body);
    res.status(result.status).json(result.body);
  });

  app.get("/oauth/authorize", (req, res) => {
    const result = auth.startAuthorize(queryStrings(req));
    if (result.type === "redirect") {
      res.redirect(result.location);
      return;
    }
    res.status(result.status).json(result.body);
  });

  app.get("/oauth/github/callback", async (req, res) => {
    const query = queryStrings(req);
    if (!query.state) {
      res.status(400).json({ error: "invalid_request", error_description: "Missing state." });
      return;
    }
    if (query.error) {
      const result = auth.denyLogin(query.state);
      sendStart(res, result);
      return;
    }
    if (!query.code) {
      res.status(400).json({ error: "invalid_request", error_description: "Missing code." });
      return;
    }
    if (!config.signInConfigured || !config.githubClientId || !config.githubClientSecret) {
      sendStart(res, auth.failLogin(query.state));
      return;
    }
    try {
      const user = await exchangeGithubCode({
        tokenUrl: config.githubTokenUrl,
        userUrl: config.githubUserUrl,
        clientId: config.githubClientId,
        clientSecret: config.githubClientSecret,
        code: query.code,
        redirectUri: githubCallbackUrl(config.publicBaseUrl),
      });
      sendStart(res, auth.finishLogin(query.state, user.userId));
    } catch {
      console.error("GitHub login could not be finished.");
      sendStart(res, auth.failLogin(query.state));
    }
  });

  app.post("/oauth/token", async (req, res) => {
    res.setHeader("cache-control", "no-store");
    res.setHeader("pragma", "no-cache");
    const result = await auth.exchangeToken(tokenBody(req.body));
    res.status(result.status).json(result.body);
  });
}

function sendStart(
  res: { redirect: (url: string) => void; status: (code: number) => { json: (body: unknown) => void } },
  result: ReturnType<AuthService["finishLogin"]>,
): void {
  if (result.type === "redirect") {
    res.redirect(result.location);
    return;
  }
  res.status(result.status).json(result.body);
}

function queryStrings(req: Request): Record<string, string | undefined> {
  const out: Record<string, string | undefined> = {};
  for (const [key, value] of Object.entries(req.query)) {
    if (typeof value === "string") out[key] = value;
    else if (Array.isArray(value) && typeof value[0] === "string") out[key] = value[0];
  }
  return out;
}

function tokenBody(body: unknown): Record<string, string | undefined> {
  if (!body || typeof body !== "object" || Array.isArray(body)) return {};
  const out: Record<string, string | undefined> = {};
  for (const [key, value] of Object.entries(body)) {
    if (typeof value === "string") out[key] = value;
  }
  return out;
}
