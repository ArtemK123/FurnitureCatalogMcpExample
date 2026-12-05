import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import type { AuthInfo } from "@modelcontextprotocol/sdk/server/auth/types.js";
import { createMemoryDatabase } from "../db/memory.js";
import { mcpResource, type AppConfig } from "../config.js";
import type { ClientRepository } from "./client-store.js";
import { consentPage } from "./consent.js";
import { GITHUB_LOGIN_SCOPE, githubCallbackUrl } from "./github.js";
import { readAccessToken, signAccessToken } from "./jwt.js";
import { isS256Challenge, verifyPkce } from "./pkce.js";
import type { RefreshRepository } from "./refresh-store.js";
import { ACCOUNT_TTL_MS } from "./ttl.js";

const CODE_TTL_MS = 60_000;
export const LOGIN_TTL_MS = 10 * 60_000;

type ClientRecord = {
  clientId: string;
  clientName?: string;
  redirectUris: string[];
  flexibleRedirects: boolean;
  expiresAt: number | null;
};

type LoginTxn = {
  clientId: string;
  redirectUri: string;
  codeChallenge: string;
  clientState: string;
  resource: string;
  browserToken: string;
  expiresAt: number;
};

type AuthCode = {
  clientId: string;
  redirectUri: string;
  codeChallenge: string;
  userId: string;
  login: string;
  resource: string;
  expiresAt: number;
};

export type JsonResult = { type: "json"; status: number; body: Record<string, unknown> };
export type RedirectResult = { type: "redirect"; location: string };
export type HtmlResult = { type: "html"; status: number; body: string; browserToken: string };
export type StartResult = JsonResult | RedirectResult | HtmlResult;

export type BrowserProof = {
  browserToken: string | undefined;
  originOk: boolean;
};

export type AuthService = {
  register(body: unknown): Promise<JsonResult>;
  startAuthorize(query: Record<string, string | undefined>): Promise<StartResult>;
  confirmConsent(state: string, proof: BrowserProof): StartResult;
  denyConsent(state: string, proof: BrowserProof): StartResult;
  beginCallback(state: string, browserToken: string | undefined): JsonResult | null;
  finishLogin(state: string, user: { userId: string; login: string }, browserToken: string | undefined): StartResult;
  denyLogin(state: string, browserToken: string | undefined): StartResult;
  failLogin(state: string, browserToken: string | undefined): StartResult;
  exchangeToken(body: Record<string, string | undefined>): Promise<JsonResult>;
  verifyAccessToken(token: string): Promise<AuthInfo | null>;
};

export type AuthOptions = {
  refreshTokens?: RefreshRepository;
  clients?: ClientRepository;
  now?: () => number;
};

export function createAuthService(config: AppConfig, options: AuthOptions = {}): AuthService {
  const stored = repositories(options);
  const refreshTokens = stored.refreshTokens;
  const clients = stored.clients;
  const now = options.now ?? Date.now;
  const pending = new Map<string, LoginTxn>();
  const logins = new Map<string, LoginTxn>();
  const codes = new Map<string, AuthCode>();
  const publicRecord: ClientRecord | undefined = config.publicClientId
    ? {
        clientId: config.publicClientId,
        redirectUris: config.publicClientRedirectUris,
        flexibleRedirects: config.publicClientRedirectUris.length === 0,
        expiresAt: null,
      }
    : undefined;

  function sweep(): void {
    const at = now();
    for (const [key, txn] of pending) if (txn.expiresAt <= at) pending.delete(key);
    for (const [key, txn] of logins) if (txn.expiresAt <= at) logins.delete(key);
    for (const [key, code] of codes) if (code.expiresAt <= at) codes.delete(key);
  }

  async function clientById(clientId: string): Promise<ClientRecord | undefined> {
    if (publicRecord && clientId === publicRecord.clientId) return publicRecord;
    const storedClient = await clients.find(clientId);
    if (!storedClient || storedClient.expiresAt <= now()) return undefined;
    return {
      clientId: storedClient.clientId,
      ...(storedClient.clientName ? { clientName: storedClient.clientName } : {}),
      redirectUris: storedClient.redirectUris,
      flexibleRedirects: false,
      expiresAt: storedClient.expiresAt,
    };
  }

  function redirectAllowed(client: ClientRecord, redirectUri: string): boolean {
    if (client.redirectUris.length > 0) return client.redirectUris.includes(redirectUri);
    return client.flexibleRedirects && safeRedirect(redirectUri);
  }

  function fail(redirectUri: string, state: string | undefined, error: string, description: string): RedirectResult {
    return {
      type: "redirect",
      location: errorRedirect(redirectUri, state, error, description, config.publicBaseUrl),
    };
  }

  function findPending(state: string): LoginTxn | JsonResult {
    sweep();
    const txn = pending.get(state);
    if (!txn) return json(400, "invalid_request", "This login attempt expired. Start again.");
    return txn;
  }

  function findLogin(state: string, browserToken: string | undefined): LoginTxn | JsonResult {
    sweep();
    const txn = logins.get(state);
    if (!txn) return json(400, "invalid_request", "This login attempt expired. Start again.");
    if (!browserOk(txn.browserToken, browserToken)) {
      return json(400, "invalid_request", "This login attempt does not match this browser.");
    }
    return txn;
  }

  return {
    async register(body) {
      sweep();
      if (!isRecord(body)) {
        return json(400, "invalid_client_metadata", "Registration body must be a JSON object.");
      }
      const redirectUris = stringList(body.redirect_uris);
      if (!redirectUris || redirectUris.length < 1 || redirectUris.length > 10) {
        return json(400, "invalid_redirect_uri", "redirect_uris must list 1 to 10 absolute URLs.");
      }
      if (redirectUris.some((uri) => !safeRedirect(uri))) {
        return json(400, "invalid_redirect_uri", "Redirect URLs must be https, loopback http, cursor, or vscode.");
      }
      const method = body.token_endpoint_auth_method;
      if (method != null && method !== "none") {
        return json(400, "invalid_client_metadata", "Only token_endpoint_auth_method none is supported.");
      }
      const grants = stringList(body.grant_types);
      if (grants && grants.some((grant) => grant !== "authorization_code" && grant !== "refresh_token")) {
        return json(400, "invalid_client_metadata", "Supported grants are authorization_code and refresh_token.");
      }
      const responses = stringList(body.response_types);
      if (responses && (responses.length !== 1 || responses[0] !== "code")) {
        return json(400, "invalid_client_metadata", "The only response type is code.");
      }
      const clientName = typeof body.client_name === "string" ? body.client_name.slice(0, 120) : null;
      const clientId = `pub_${randomBytes(16).toString("base64url")}`;
      const createdAt = Math.floor(now() / 1000);
      await clients.save({
        clientId,
        clientName,
        redirectUris,
        expiresAt: now() + ACCOUNT_TTL_MS,
      });
      return {
        type: "json",
        status: 201,
        body: {
          client_id: clientId,
          client_id_issued_at: createdAt,
          ...(clientName ? { client_name: clientName } : {}),
          redirect_uris: redirectUris,
          grant_types: ["authorization_code", "refresh_token"],
          response_types: ["code"],
          token_endpoint_auth_method: "none",
        },
      };
    },

    async startAuthorize(query) {
      sweep();
      const clientId = query.client_id;
      const redirectUri = query.redirect_uri;
      if (!clientId || !redirectUri) {
        return json(400, "invalid_request", "client_id and redirect_uri are required.");
      }
      const client = await clientById(clientId);
      if (!client) return json(400, "invalid_client", "Unknown client_id.");
      if (!redirectAllowed(client, redirectUri)) {
        return json(400, "invalid_request", "redirect_uri is not registered for that client_id.");
      }
      if (query.response_type !== "code") return fail(redirectUri, query.state, "invalid_request", "response_type must be code.");
      if (query.code_challenge_method !== "S256" || !isS256Challenge(query.code_challenge)) {
        return fail(redirectUri, query.state, "invalid_request", "PKCE S256 is required.");
      }
      if (!query.state) return fail(redirectUri, query.state, "invalid_request", "state is required.");
      if (!scopeOk(query.scope)) return fail(redirectUri, query.state, "invalid_scope", "The only scope is projects.");
      const resource = mcpResource(config.publicBaseUrl);
      if (!resourceOk(query.resource, resource)) {
        return fail(redirectUri, query.state, "invalid_target", "resource must be this server's MCP URL.");
      }
      if (!config.signInConfigured || !config.githubClientId) {
        return fail(redirectUri, query.state, "server_error", "Sign-in is not configured on this server.");
      }
      const consentId = randomBytes(32).toString("base64url");
      const browserToken = randomBytes(32).toString("base64url");
      pending.set(consentId, {
        clientId,
        redirectUri,
        codeChallenge: query.code_challenge,
        clientState: query.state,
        resource,
        browserToken,
        expiresAt: now() + LOGIN_TTL_MS,
      });
      return {
        type: "html",
        status: 200,
        browserToken,
        body: consentPage({
          clientLabel: client.clientName ? `${client.clientName} (${client.clientId})` : client.clientId,
          redirectUri,
          scopes: "projects",
          githubScope: GITHUB_LOGIN_SCOPE,
          state: consentId,
        }),
      };
    },

    confirmConsent(state, proof) {
      const txn = findPending(state);
      if (isJson(txn)) return txn;
      const rejected = rejectProof(txn, proof);
      if (rejected) return rejected;
      if (!config.signInConfigured || !config.githubClientId) {
        return fail(txn.redirectUri, txn.clientState, "server_error", "Sign-in is not configured on this server.");
      }
      pending.delete(state);
      const githubState = randomBytes(32).toString("base64url");
      logins.set(githubState, txn);
      const github = new URL(config.githubAuthorizeUrl);
      github.searchParams.set("client_id", config.githubClientId);
      github.searchParams.set("redirect_uri", githubCallbackUrl(config.publicBaseUrl));
      github.searchParams.set("scope", GITHUB_LOGIN_SCOPE);
      github.searchParams.set("state", githubState);
      return { type: "redirect", location: github.toString() };
    },

    denyConsent(state, proof) {
      const txn = findPending(state);
      if (isJson(txn)) return txn;
      const rejected = rejectProof(txn, proof);
      if (rejected) return rejected;
      pending.delete(state);
      return fail(txn.redirectUri, txn.clientState, "access_denied", "The catalog login was declined.");
    },

    beginCallback(state, browserToken) {
      const txn = findLogin(state, browserToken);
      if (isJson(txn)) return txn;
      return null;
    },

    finishLogin(state, user, browserToken) {
      const txn = findLogin(state, browserToken);
      if (isJson(txn)) return txn;
      logins.delete(state);
      const code = randomBytes(32).toString("base64url");
      codes.set(code, {
        clientId: txn.clientId,
        redirectUri: txn.redirectUri,
        codeChallenge: txn.codeChallenge,
        userId: user.userId,
        login: user.login,
        resource: txn.resource,
        expiresAt: now() + CODE_TTL_MS,
      });
      const back = new URL(txn.redirectUri);
      back.searchParams.set("code", code);
      back.searchParams.set("state", txn.clientState);
      back.searchParams.set("iss", config.publicBaseUrl);
      return { type: "redirect", location: back.toString() };
    },

    denyLogin(state, browserToken) {
      const txn = findLogin(state, browserToken);
      if (isJson(txn)) return txn;
      logins.delete(state);
      return fail(txn.redirectUri, txn.clientState, "access_denied", "GitHub login was declined.");
    },

    failLogin(state, browserToken) {
      const txn = findLogin(state, browserToken);
      if (isJson(txn)) return txn;
      logins.delete(state);
      return fail(txn.redirectUri, txn.clientState, "server_error", "GitHub login did not finish.");
    },

    async exchangeToken(body) {
      sweep();
      const clientId = body.client_id;
      if (!clientId || !(await clientById(clientId))) return json(400, "invalid_client", "Unknown client_id.");
      const resource = mcpResource(config.publicBaseUrl);
      if (!resourceOk(body.resource, resource)) {
        return json(400, "invalid_target", "resource must be this server's MCP URL.");
      }
      if (body.grant_type === "refresh_token") return refresh(body, clientId);
      if (body.grant_type !== "authorization_code") {
        return json(400, "unsupported_grant_type", "Use authorization_code or refresh_token.");
      }
      if (!body.code || !body.redirect_uri || !body.code_verifier) {
        return json(400, "invalid_request", "code, redirect_uri, and code_verifier are required.");
      }
      const pendingCode = codes.get(body.code);
      if (!pendingCode || pendingCode.expiresAt <= now()) {
        codes.delete(body.code);
        return json(400, "invalid_grant", "The code is unknown or already used.");
      }
      if (pendingCode.clientId !== clientId || pendingCode.redirectUri !== body.redirect_uri) {
        return json(400, "invalid_grant", "The code does not match this client.");
      }
      if (!verifyPkce(body.code_verifier, pendingCode.codeChallenge)) {
        codes.delete(body.code);
        return json(400, "invalid_grant", "PKCE verification failed.");
      }
      codes.delete(body.code);
      return issue(clientId, pendingCode.userId, pendingCode.login, pendingCode.resource);
    },

    async verifyAccessToken(token) {
      const claims = await readAccessToken({
        token,
        secret: config.jwtSecret,
        issuer: config.publicBaseUrl,
        audience: mcpResource(config.publicBaseUrl),
      });
      if (!claims || !claims.scope.split(/\s+/).includes("projects")) return null;
      return {
        token,
        clientId: claims.clientId,
        scopes: ["projects"],
        ...(claims.expiresAt != null ? { expiresAt: claims.expiresAt } : {}),
        resource: new URL(mcpResource(config.publicBaseUrl)),
        extra: {
          userId: claims.userId,
          ...(claims.login ? { login: claims.login } : {}),
        },
      };
    },
  };

  async function refresh(body: Record<string, string | undefined>, clientId: string): Promise<JsonResult> {
    const current = body.refresh_token;
    if (!current) return json(400, "invalid_request", "refresh_token is required.");
    const at = now();
    const next = randomBytes(32).toString("base64url");
    const rotated = await refreshTokens.rotate(hashToken(current), hashToken(next), clientId, at, at + ACCOUNT_TTL_MS);
    if (rotated.status !== "ok") {
      return json(400, "invalid_grant", "The refresh token is unknown or already used.");
    }
    const accessToken = await signAccessToken({
      secret: config.jwtSecret,
      issuer: config.publicBaseUrl,
      audience: rotated.session.resource,
      clientId: rotated.session.clientId,
      subject: rotated.session.userId,
      login: rotated.session.login,
      ttlSeconds: config.jwtTtlSeconds,
    });
    return {
      type: "json",
      status: 200,
      body: {
        access_token: accessToken,
        token_type: "Bearer",
        expires_in: config.jwtTtlSeconds,
        refresh_token: next,
        scope: "projects",
      },
    };
  }

  async function issue(clientId: string, userId: string, login: string, resource: string): Promise<JsonResult> {
    const accessToken = await signAccessToken({
      secret: config.jwtSecret,
      issuer: config.publicBaseUrl,
      audience: resource,
      subject: userId,
      clientId,
      login,
      ttlSeconds: config.jwtTtlSeconds,
    });
    const refreshToken = randomBytes(32).toString("base64url");
    await refreshTokens.save(hashToken(refreshToken), {
      familyId: randomBytes(16).toString("base64url"),
      clientId,
      userId,
      login,
      resource,
      expiresAt: now() + ACCOUNT_TTL_MS,
    });
    return {
      type: "json",
      status: 200,
      body: {
        access_token: accessToken,
        token_type: "Bearer",
        expires_in: config.jwtTtlSeconds,
        refresh_token: refreshToken,
        scope: "projects",
      },
    };
  }
}

function repositories(options: AuthOptions): { refreshTokens: RefreshRepository; clients: ClientRepository } {
  if (options.refreshTokens && options.clients) {
    return { refreshTokens: options.refreshTokens, clients: options.clients };
  }
  const owned = createMemoryDatabase();
  return {
    refreshTokens: options.refreshTokens ?? owned.refreshTokens,
    clients: options.clients ?? owned.oauthClients,
  };
}

function rejectProof(txn: LoginTxn, proof: BrowserProof): JsonResult | null {
  if (!proof.originOk) {
    return json(400, "invalid_request", "The consent form was not submitted from this site.");
  }
  if (!browserOk(txn.browserToken, proof.browserToken)) {
    return json(400, "invalid_request", "This login attempt does not match this browser.");
  }
  return null;
}

function browserOk(expected: string, presented: string | undefined): boolean {
  if (!presented) return false;
  const left = Buffer.from(expected);
  const right = Buffer.from(presented);
  if (left.length !== right.length) return false;
  return timingSafeEqual(left, right);
}

function isJson(value: LoginTxn | JsonResult): value is JsonResult {
  return "type" in value;
}

function hashToken(token: string): string {
  return createHash("sha256").update(token).digest("base64url");
}

function json(status: number, error: string, description: string): JsonResult {
  return { type: "json", status, body: { error, error_description: description } };
}

function errorRedirect(
  redirectUri: string,
  state: string | undefined,
  error: string,
  description: string,
  issuer: string,
): string {
  const url = new URL(redirectUri);
  url.searchParams.set("error", error);
  url.searchParams.set("error_description", description);
  if (state) url.searchParams.set("state", state);
  url.searchParams.set("iss", issuer);
  return url.toString();
}

function scopeOk(scope: string | undefined): boolean {
  if (!scope?.trim()) return true;
  return scope.split(/\s+/).every((part) => part === "projects");
}

function resourceOk(requested: string | undefined, expected: string): boolean {
  if (!requested) return false;
  try {
    return canonical(requested) === canonical(expected);
  } catch {
    return false;
  }
}

function canonical(value: string): string {
  const url = new URL(value);
  url.hash = "";
  url.search = "";
  if (url.pathname.length > 1) url.pathname = url.pathname.replace(/\/+$/, "");
  return url.toString();
}

function safeRedirect(uri: string): boolean {
  try {
    const url = new URL(uri);
    if (url.username || url.password || url.hash) return false;
    if (url.protocol === "https:") return true;
    if (url.protocol === "http:" && (url.hostname === "localhost" || url.hostname === "127.0.0.1")) return true;
    if (url.protocol === "cursor:" || url.protocol === "vscode:") return true;
    return false;
  } catch {
    return false;
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value);
}

function stringList(value: unknown): string[] | null {
  if (value == null) return null;
  if (!Array.isArray(value) || value.some((item) => typeof item !== "string")) return [];
  return value as string[];
}
