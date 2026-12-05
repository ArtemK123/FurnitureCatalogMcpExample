import type { Express, Request } from "express";
import type { AppConfig } from "../config.js";
import { authorizationServerMetadata, protectedResourceMetadata } from "./metadata.js";
import { exchangeGithubCode, githubCallbackUrl } from "./github.js";
import { LOGIN_TTL_MS, type AuthService, type BrowserProof, type StartResult } from "./service.js";

export const CONSENT_COOKIE = "oauth_browser";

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

  app.post("/oauth/register", async (req, res) => {
    const result = await auth.register(req.body);
    res.status(result.status).json(result.body);
  });

  app.get("/oauth/authorize", async (req, res) => {
    sendStart(res, await auth.startAuthorize(queryStrings(req)), config);
  });

  app.post("/oauth/consent", (req, res) => {
    const state = typeof req.body?.state === "string" ? req.body.state : "";
    const decision = typeof req.body?.decision === "string" ? req.body.decision : "";
    const proof = consentProof(req, config);
    const result = decision === "allow" ? auth.confirmConsent(state, proof) : auth.denyConsent(state, proof);
    sendStart(res, result, config);
  });

  app.get("/oauth/github/callback", async (req, res) => {
    const query = queryStrings(req);
    const browserToken = readCookie(req, CONSENT_COOKIE);
    if (!query.state) {
      res.status(400).json({ error: "invalid_request", error_description: "Missing state." });
      return;
    }
    const blocked = auth.beginCallback(query.state, browserToken);
    if (blocked) {
      sendStart(res, blocked, config);
      return;
    }
    if (query.error) {
      sendStart(res, auth.denyLogin(query.state, browserToken), config);
      return;
    }
    if (!query.code) {
      res.status(400).json({ error: "invalid_request", error_description: "Missing code." });
      return;
    }
    if (!config.signInConfigured || !config.githubClientId || !config.githubClientSecret) {
      sendStart(res, auth.failLogin(query.state, browserToken), config);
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
      sendStart(res, auth.finishLogin(query.state, user, browserToken), config);
    } catch {
      console.error("GitHub login could not be finished.");
      sendStart(res, auth.failLogin(query.state, browserToken), config);
    }
  });

  app.post("/oauth/token", async (req, res) => {
    res.setHeader("cache-control", "no-store");
    res.setHeader("pragma", "no-cache");
    const result = await auth.exchangeToken(tokenBody(req.body));
    res.status(result.status).json(result.body);
  });
}

export function consentCookieHeader(token: string, secure: boolean): string {
  const parts = [
    `${CONSENT_COOKIE}=${token}`,
    "HttpOnly",
    "SameSite=Lax",
    "Path=/oauth",
    `Max-Age=${LOGIN_TTL_MS / 1000}`,
  ];
  if (secure) parts.push("Secure");
  return parts.join("; ");
}

export function consentOriginOk(
  headers: { origin?: string; secFetchSite?: string },
  expectedOrigin: string,
): boolean {
  if (headers.origin) return headers.origin === expectedOrigin;
  return headers.secFetchSite === "same-origin" || headers.secFetchSite === "same-site";
}

function consentProof(req: Request, config: AppConfig): BrowserProof {
  return {
    browserToken: readCookie(req, CONSENT_COOKIE),
    originOk: consentOriginOk(
      { origin: req.get("origin"), secFetchSite: req.get("sec-fetch-site") },
      new URL(config.publicBaseUrl).origin,
    ),
  };
}

function sendStart(
  res: {
    redirect: (url: string) => void;
    status: (code: number) => { json: (body: unknown) => void; type: (mime: string) => { send: (body: string) => void } };
    setHeader: (name: string, value: string) => void;
  },
  result: StartResult,
  config: AppConfig,
): void {
  if (result.type === "redirect") {
    res.redirect(result.location);
    return;
  }
  if (result.type === "html") {
    res.setHeader("cache-control", "no-store");
    res.setHeader("content-security-policy", "frame-ancestors 'none'");
    res.setHeader("x-frame-options", "DENY");
    res.setHeader("set-cookie", consentCookieHeader(result.browserToken, config.publicBaseUrl.startsWith("https://")));
    res.status(result.status).type("html").send(result.body);
    return;
  }
  res.status(result.status).json(result.body);
}

function readCookie(req: Request, name: string): string | undefined {
  const header = req.get("cookie");
  if (!header) return undefined;
  for (const part of header.split(";")) {
    const separator = part.indexOf("=");
    if (separator < 0) continue;
    if (part.slice(0, separator).trim() !== name) continue;
    const value = part.slice(separator + 1).trim();
    return value || undefined;
  }
  return undefined;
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
