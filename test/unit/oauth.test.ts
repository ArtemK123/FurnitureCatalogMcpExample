import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { createServer, type Server } from "node:http";
import { describe, it } from "node:test";
import { loadConfig } from "../../src/config.js";
import { createMemoryDatabase } from "../../src/db/memory.js";
import { createOauthClientRepository, databaseSchemaSql } from "../../src/db/postgres.js";
import { ACCOUNT_TTL_MS } from "../../src/auth/ttl.js";
import { exchangeGithubCode, GITHUB_CALLBACK_PATH } from "../../src/auth/github.js";
import { consentCookieHeader, consentOriginOk } from "../../src/auth/routes.js";
import { SignJWT } from "jose";
import { authorizationServerMetadata, protectedResourceMetadata } from "../../src/auth/metadata.js";
import { createAuthService } from "../../src/auth/service.js";
import type { Catalog } from "../../src/catalog/types.js";
import { createApp } from "../../src/http/app.js";
import { createProjectStore } from "../../src/projects/store.js";

const BASE = "http://127.0.0.1:3000";
const REDIRECT = "http://127.0.0.1:8765/callback";

describe("oauth service", () => {
  it("SPEC-28 defaults the GitHub token URL and allows a test stub", () => {
    const defaults = loadConfig({ JWT_SECRET: "unit-test-jwt-secret" });
    assert.equal(defaults.githubTokenUrl, "https://github.com/login/oauth/access_token");
    assert.equal(defaults.githubAuthorizeUrl, "https://github.com/login/oauth/authorize");
    assert.equal(defaults.githubUserUrl, "https://api.github.com/user");
    assert.equal(defaults.signInConfigured, false);
    assert.equal(defaults.revision, "unknown");

    const stamped = loadConfig({ GIT_SHA: "abc123", JWT_SECRET: "unit-test-jwt-secret" });
    assert.equal(stamped.revision, "abc123");

    const stubbed = loadConfig({
      GITHUB_CLIENT_ID: "github-id-example",
      GITHUB_CLIENT_SECRET: "github-secret-example",
      GITHUB_TOKEN_URL: "http://127.0.0.1:9/access_token",
      JWT_SECRET: "unit-test-jwt-secret",
    });
    assert.equal(stubbed.signInConfigured, true);
    assert.equal(stubbed.githubTokenUrl, "http://127.0.0.1:9/access_token");
  });

  it("SPEC-12 stays unsigned-in when only one GitHub value is set", () => {
    const config = loadConfig({
      GITHUB_CLIENT_ID: "github-id-example",
      JWT_SECRET: "unit-test-jwt-secret",
    });
    assert.equal(config.signInConfigured, false);
  });

  it("SPEC-16 and SPEC-17 describe the resource and the authorization server", () => {
    const resource = protectedResourceMetadata(BASE);
    assert.equal(resource.resource, `${BASE}/mcp`);
    assert.deepEqual(resource.authorization_servers, [BASE]);
    assert.deepEqual(resource.bearer_methods_supported, ["header"]);

    const server = authorizationServerMetadata(BASE);
    assert.equal(server.issuer, BASE);
    assert.equal(server.authorization_endpoint, `${BASE}/oauth/authorize`);
    assert.equal(server.token_endpoint, `${BASE}/oauth/token`);
    assert.equal(server.registration_endpoint, `${BASE}/oauth/register`);
    assert.deepEqual(server.code_challenge_methods_supported, ["S256"]);
    assert.deepEqual(server.token_endpoint_auth_methods_supported, ["none"]);
    assert.equal(server.authorization_response_iss_parameter_supported, true);
  });

  it("refuses to boot without JWT_SECRET", () => {
    assert.throws(() => loadConfig({}), /JWT_SECRET/);
  });

  it("SPEC-18 registers a public client and rejects a non-loopback http redirect", async () => {
    const auth = service();
    const created = await auth.register({
      client_name: "playground",
      redirect_uris: [REDIRECT],
      grant_types: ["authorization_code", "refresh_token"],
      response_types: ["code"],
      token_endpoint_auth_method: "none",
    });
    assert.equal(created.status, 201);
    assert.equal(created.body.token_endpoint_auth_method, "none");
    assert.equal(typeof created.body.client_id, "string");

    const rejected = await auth.register({
      redirect_uris: ["http://example.com/cb"],
      token_endpoint_auth_method: "none",
    });
    assert.equal(rejected.status, 400);
  });

  it("SPEC-19 rejects plain PKCE", async () => {
    const auth = service();
    const started = await auth.startAuthorize({
      response_type: "code",
      client_id: "cursor-public",
      redirect_uri: REDIRECT,
      code_challenge: "a".repeat(50),
      code_challenge_method: "plain",
      state: "client-state",
    });
    assert.equal(started.type, "redirect");
    if (started.type === "redirect") {
      const url = new URL(started.location);
      assert.equal(url.searchParams.get("error"), "invalid_request");
      assert.equal(url.searchParams.get("iss"), BASE);
      assert.equal(url.searchParams.get("code"), null);
    }
  });

  it("SPEC-19 SPEC-20 SPEC-21 SPEC-25 SPEC-26 issues our JWT from the public client id", async () => {
    const auth = service();
    const verifier = "b".repeat(50);
    const challenge = createHash("sha256").update(verifier).digest("base64url");
    const session = await consented(auth, {
      response_type: "code",
      client_id: "cursor-public",
      redirect_uri: REDIRECT,
      code_challenge: challenge,
      code_challenge_method: "S256",
      state: "client-state",
      scope: "projects",
      resource: `${BASE}/mcp`,
    });
    const github = new URL(session.location);
    assert.equal(github.searchParams.get("scope"), "read:user");
    assert.match(github.searchParams.get("redirect_uri") ?? "", new RegExp(`${GITHUB_CALLBACK_PATH}$`));

    const finished = auth.finishLogin(
      github.searchParams.get("state") ?? "",
      {
        userId: "4242",
        login: "playground",
      },
      session.browserToken,
    );
    assert.equal(finished.type, "redirect");
    if (finished.type !== "redirect") return;
    const back = new URL(finished.location);
    assert.equal(back.searchParams.get("state"), "client-state");
    const code = back.searchParams.get("code");
    assert.ok(code);

    const bad = await auth.exchangeToken({
      grant_type: "authorization_code",
      code,
      redirect_uri: REDIRECT,
      client_id: "cursor-public",
      code_verifier: "c".repeat(50),
      resource: `${BASE}/mcp`,
    });
    assert.equal(bad.status, 400);
    assert.equal(bad.body.error, "invalid_grant");
    assert.equal("access_token" in bad.body, false);

    const again = await consented(auth, {
      response_type: "code",
      client_id: "cursor-public",
      redirect_uri: REDIRECT,
      code_challenge: challenge,
      code_challenge_method: "S256",
      state: "client-state-2",
      resource: `${BASE}/mcp`,
    });
    const second = auth.finishLogin(
      new URL(again.location).searchParams.get("state") ?? "",
      {
        userId: "4242",
        login: "playground",
      },
      again.browserToken,
    );
    if (second.type !== "redirect") throw new Error("expected a code");
    const goodCode = new URL(second.location).searchParams.get("code");
    assert.equal(new URL(second.location).searchParams.get("iss"), BASE);
    const token = await auth.exchangeToken({
      grant_type: "authorization_code",
      code: goodCode ?? "",
      redirect_uri: REDIRECT,
      client_id: "cursor-public",
      code_verifier: verifier,
      resource: `${BASE}/mcp`,
    });
    assert.equal(token.status, 200);
    assert.equal(token.body.expires_in, 900);
    assert.equal(token.body.token_type, "Bearer");
    const accessToken = token.body.access_token;
    assert.equal(typeof accessToken, "string");
    if (typeof accessToken !== "string") return;
    const payload = JSON.parse(Buffer.from(accessToken.split(".")[1] ?? "", "base64url").toString("utf8")) as {
      exp?: number;
      iat?: number;
      sub?: string;
      login?: string;
    };
    assert.equal(payload.sub, "4242");
    assert.equal(payload.login, "playground");
    assert.ok(payload.exp != null && payload.iat != null);
    assert.ok(payload.exp - payload.iat >= 14 * 60 && payload.exp - payload.iat <= 16 * 60);
    const verified = await auth.verifyAccessToken(accessToken);
    assert.equal(verified?.extra?.userId, "4242");
    assert.equal(verified?.extra?.login, "playground");

    const refreshToken = token.body.refresh_token;
    assert.equal(typeof refreshToken, "string");
    const refreshed = await auth.exchangeToken({
      grant_type: "refresh_token",
      refresh_token: typeof refreshToken === "string" ? refreshToken : "",
      client_id: "cursor-public",
      resource: `${BASE}/mcp`,
    });
    assert.equal(refreshed.status, 200);
    assert.equal(typeof refreshed.body.access_token, "string");
    assert.notEqual(refreshed.body.access_token, accessToken);
    const refreshedToken = refreshed.body.access_token;
    if (typeof refreshedToken !== "string") return;
    const refreshedClaims = await auth.verifyAccessToken(refreshedToken);
    assert.equal(refreshedClaims?.extra?.login, "playground");

    const legacy = await new SignJWT({ client_id: "cursor-public", scope: "projects" })
      .setProtectedHeader({ alg: "HS256" })
      .setIssuer(BASE)
      .setAudience(`${BASE}/mcp`)
      .setSubject("4242")
      .setIssuedAt()
      .setExpirationTime("15m")
      .sign(new TextEncoder().encode("unit-test-jwt-secret"));
    const legacyClaims = await auth.verifyAccessToken(legacy);
    assert.equal(legacyClaims?.extra?.userId, "4242");
    assert.equal(legacyClaims?.extra?.login, undefined);

    const reused = await auth.exchangeToken({
      grant_type: "refresh_token",
      refresh_token: typeof refreshToken === "string" ? refreshToken : "",
      client_id: "cursor-public",
      resource: `${BASE}/mcp`,
    });
    assert.equal(reused.status, 400);
    assert.equal(reused.body.error, "invalid_grant");
    const successor = refreshed.body.refresh_token;
    const afterReuse = await auth.exchangeToken({
      grant_type: "refresh_token",
      refresh_token: typeof successor === "string" ? successor : "",
      client_id: "cursor-public",
      resource: `${BASE}/mcp`,
    });
    assert.equal(afterReuse.status, 400);
    assert.equal(afterReuse.body.error, "invalid_grant");
  });

  it("rejects a missing resource on authorize and on the token endpoint", async () => {
    const auth = service();
    const challenge = createHash("sha256").update("d".repeat(50)).digest("base64url");
    const started = await auth.startAuthorize({
      response_type: "code",
      client_id: "cursor-public",
      redirect_uri: REDIRECT,
      code_challenge: challenge,
      code_challenge_method: "S256",
      state: "client-state",
    });
    assert.equal(started.type, "redirect");
    if (started.type !== "redirect") return;
    const denied = new URL(started.location);
    assert.equal(denied.searchParams.get("error"), "invalid_target");
    assert.equal(denied.searchParams.get("iss"), BASE);

    const token = await auth.exchangeToken({
      grant_type: "refresh_token",
      refresh_token: "not-a-token",
      client_id: "cursor-public",
    });
    assert.equal(token.status, 400);
    assert.equal(token.body.error, "invalid_target");
  });

  it("expires a dynamic client after seven days and keeps the configured public client", async () => {
    let clock = Date.now();
    const auth = createAuthService(
      loadConfig({
        PUBLIC_BASE_URL: BASE,
        GITHUB_CLIENT_ID: "github-id-example",
        GITHUB_CLIENT_SECRET: "github-secret-example",
        GITHUB_AUTHORIZE_URL: "https://github.example/authorize",
        OAUTH_PUBLIC_CLIENT_ID: "cursor-public",
        JWT_SECRET: "unit-test-jwt-secret",
      }),
      { now: () => clock },
    );
    const created = await auth.register({
      redirect_uris: [REDIRECT],
      token_endpoint_auth_method: "none",
      client_name: "week-old",
    });
    assert.equal(created.status, 201);
    const clientId = String(created.body.client_id);
    const challenge = createHash("sha256").update("d".repeat(50)).digest("base64url");
    const fresh = await auth.startAuthorize({
      response_type: "code",
      client_id: clientId,
      redirect_uri: REDIRECT,
      code_challenge: challenge,
      code_challenge_method: "S256",
      state: "still-here",
      resource: `${BASE}/mcp`,
    });
    assert.equal(fresh.type, "html");
    clock += ACCOUNT_TTL_MS + 1;
    const expired = await auth.startAuthorize({
      response_type: "code",
      client_id: clientId,
      redirect_uri: REDIRECT,
      code_challenge: challenge,
      code_challenge_method: "S256",
      state: "too-late",
      resource: `${BASE}/mcp`,
    });
    assert.equal(expired.type, "json");
    if (expired.type === "json") assert.equal(expired.body.error, "invalid_client");
    const pub = await auth.startAuthorize({
      response_type: "code",
      client_id: "cursor-public",
      redirect_uri: REDIRECT,
      code_challenge: challenge,
      code_challenge_method: "S256",
      state: "public-still",
      resource: `${BASE}/mcp`,
    });
    assert.equal(pub.type, "html");
  });

  it("rotates a refresh token from a new service on the same store, then reuse revokes the family", async () => {
    const database = createMemoryDatabase();
    const config = loadConfig({
      PUBLIC_BASE_URL: BASE,
      GITHUB_CLIENT_ID: "github-id-example",
      GITHUB_CLIENT_SECRET: "github-secret-example",
      GITHUB_AUTHORIZE_URL: "https://github.example/authorize",
      OAUTH_PUBLIC_CLIENT_ID: "cursor-public",
      JWT_SECRET: "unit-test-jwt-secret",
    });
    const first = createAuthService(config, { refreshTokens: database.refreshTokens });
    const verifier = "h".repeat(50);
    const challenge = createHash("sha256").update(verifier).digest("base64url");
    const github = await consented(first, {
      response_type: "code",
      client_id: "cursor-public",
      redirect_uri: REDIRECT,
      code_challenge: challenge,
      code_challenge_method: "S256",
      state: "persist",
      resource: `${BASE}/mcp`,
    });
    const finished = first.finishLogin(
      new URL(github.location).searchParams.get("state") ?? "",
      {
        userId: "7",
        login: "kept",
      },
      github.browserToken,
    );
    if (finished.type !== "redirect") throw new Error("expected a code");
    const code = new URL(finished.location).searchParams.get("code") ?? "";
    const token = await first.exchangeToken({
      grant_type: "authorization_code",
      code,
      redirect_uri: REDIRECT,
      client_id: "cursor-public",
      code_verifier: verifier,
      resource: `${BASE}/mcp`,
    });
    assert.equal(token.status, 200);
    const refreshToken = String(token.body.refresh_token);
    const second = createAuthService(config, { refreshTokens: database.refreshTokens });
    const rotated = await second.exchangeToken({
      grant_type: "refresh_token",
      refresh_token: refreshToken,
      client_id: "cursor-public",
      resource: `${BASE}/mcp`,
    });
    assert.equal(rotated.status, 200);
    const reused = await first.exchangeToken({
      grant_type: "refresh_token",
      refresh_token: refreshToken,
      client_id: "cursor-public",
      resource: `${BASE}/mcp`,
    });
    assert.equal(reused.body.error, "invalid_grant");
    const successor = await second.exchangeToken({
      grant_type: "refresh_token",
      refresh_token: String(rotated.body.refresh_token),
      client_id: "cursor-public",
      resource: `${BASE}/mcp`,
    });
    assert.equal(successor.body.error, "invalid_grant");
  });

  it("SPEC-20 keeps the GitHub login and drops the access token", async () => {
    const original = globalThis.fetch;
    const secret = "gh-token-do-not-keep";
    globalThis.fetch = async (url, init) => {
      const href = String(url);
      if (href.endsWith("/access_token")) {
        return Response.json({ access_token: secret, token_type: "bearer" });
      }
      const headers = new Headers(init?.headers);
      if (headers.get("authorization") !== `Bearer ${secret}`) {
        return new Response("nope", { status: 401 });
      }
      return Response.json({ id: 4242, login: "playground" });
    };
    try {
      const user = await exchangeGithubCode({
        tokenUrl: "http://github.test/access_token",
        userUrl: "http://github.test/user",
        clientId: "client",
        clientSecret: "secret",
        code: "code",
        redirectUri: "http://127.0.0.1/callback",
      });
      assert.deepEqual(user, { userId: "4242", login: "playground" });
      assert.equal(JSON.stringify(user).includes(secret), false);
    } finally {
      globalThis.fetch = original;
    }
  });

  it("keeps a dynamic client so a new service can refresh it, then rejects it after seven days", async () => {
    const database = createMemoryDatabase();
    const config = loadConfig({
      PUBLIC_BASE_URL: BASE,
      GITHUB_CLIENT_ID: "github-id-example",
      GITHUB_CLIENT_SECRET: "github-secret-example",
      GITHUB_AUTHORIZE_URL: "https://github.example/authorize",
      JWT_SECRET: "unit-test-jwt-secret",
    });
    const first = createAuthService(config, { refreshTokens: database.refreshTokens, clients: database.oauthClients });
    const created = await first.register({
      client_name: "kept-client",
      redirect_uris: [REDIRECT],
      token_endpoint_auth_method: "none",
    });
    assert.equal(created.status, 201);
    const clientId = String(created.body.client_id);
    assert.match(clientId, /^pub_/);
    const verifier = "k".repeat(50);
    const challenge = createHash("sha256").update(verifier).digest("base64url");
    const github = await consented(first, {
      response_type: "code",
      client_id: clientId,
      redirect_uri: REDIRECT,
      code_challenge: challenge,
      code_challenge_method: "S256",
      state: "client-persist",
      resource: `${BASE}/mcp`,
    });
    const finished = first.finishLogin(
      new URL(github.location).searchParams.get("state") ?? "",
      { userId: "9", login: "durable" },
      github.browserToken,
    );
    if (finished.type !== "redirect") throw new Error("expected a code");
    const code = new URL(finished.location).searchParams.get("code") ?? "";
    const token = await first.exchangeToken({
      grant_type: "authorization_code",
      code,
      redirect_uri: REDIRECT,
      client_id: clientId,
      code_verifier: verifier,
      resource: `${BASE}/mcp`,
    });
    assert.equal(token.status, 200);
    const second = createAuthService(config, { refreshTokens: database.refreshTokens, clients: database.oauthClients });
    const rotated = await second.exchangeToken({
      grant_type: "refresh_token",
      refresh_token: String(token.body.refresh_token),
      client_id: clientId,
      resource: `${BASE}/mcp`,
    });
    assert.equal(rotated.status, 200);
    assert.equal(typeof rotated.body.access_token, "string");

    let clock = Date.now();
    const expiring = createMemoryDatabase();
    const early = createAuthService(config, {
      refreshTokens: expiring.refreshTokens,
      clients: expiring.oauthClients,
      now: () => clock,
    });
    const aged = await early.register({
      redirect_uris: [REDIRECT],
      token_endpoint_auth_method: "none",
      client_name: "aged",
    });
    const agedId = String(aged.body.client_id);
    clock += ACCOUNT_TTL_MS + 1;
    const later = createAuthService(config, {
      refreshTokens: expiring.refreshTokens,
      clients: expiring.oauthClients,
      now: () => clock,
    });
    const rejected = await later.startAuthorize({
      response_type: "code",
      client_id: agedId,
      redirect_uri: REDIRECT,
      code_challenge: challenge,
      code_challenge_method: "S256",
      state: "too-late",
      resource: `${BASE}/mcp`,
    });
    assert.equal(rejected.type, "json");
    if (rejected.type === "json") assert.equal(rejected.body.error, "invalid_client");
    const refreshed = await later.exchangeToken({
      grant_type: "refresh_token",
      refresh_token: "whatever",
      client_id: agedId,
      resource: `${BASE}/mcp`,
    });
    assert.equal(refreshed.status, 400);
    assert.equal(refreshed.body.error, "invalid_client");
  });

  it("does not mint the GitHub state until consent is approved for this browser", async () => {
    const auth = service();
    const challenge = createHash("sha256").update("m".repeat(50)).digest("base64url");
    const started = await auth.startAuthorize({
      response_type: "code",
      client_id: "cursor-public",
      redirect_uri: REDIRECT,
      code_challenge: challenge,
      code_challenge_method: "S256",
      state: "client-state",
      resource: `${BASE}/mcp`,
    });
    assert.equal(started.type, "html");
    if (started.type !== "html") return;
    assert.match(started.body, /read:user/);
    assert.match(started.body, /projects/);
    assert.equal(started.body.includes(started.browserToken), false);
    const formState = /name="state" value="([^"]+)"/.exec(started.body)?.[1] ?? "";
    assert.ok(formState);
    assert.notEqual(formState, started.browserToken);
    const early = auth.finishLogin(formState, { userId: "1", login: "early" }, started.browserToken);
    assert.equal(early.type, "json");

    const missingCookie = auth.confirmConsent(formState, { browserToken: undefined, originOk: true });
    assert.equal(missingCookie.type, "json");
    if (missingCookie.type === "json") assert.equal(missingCookie.status, 400);
    const crossSite = auth.confirmConsent(formState, { browserToken: started.browserToken, originOk: false });
    assert.equal(crossSite.type, "json");
    if (crossSite.type === "json") assert.equal(crossSite.status, 400);

    const confirmed = auth.confirmConsent(formState, { browserToken: started.browserToken, originOk: true });
    assert.equal(confirmed.type, "redirect");
    if (confirmed.type !== "redirect") return;
    const githubState = new URL(confirmed.location).searchParams.get("state");
    assert.ok(githubState);
    assert.notEqual(githubState, formState);
    assert.equal(new URL(confirmed.location).searchParams.get("scope"), "read:user");
    const blocked = auth.finishLogin(githubState, { userId: "1", login: "early" }, undefined);
    assert.equal(blocked.type, "json");
    const finished = auth.finishLogin(githubState, { userId: "1", login: "early" }, started.browserToken);
    assert.equal(finished.type, "redirect");
  });
});

describe("consent http", () => {
  it("requires the consent cookie and a matching origin before GitHub", async () => {
    assert.equal(consentOriginOk({ origin: BASE }, BASE), true);
    assert.equal(consentOriginOk({ origin: "https://evil.example", secFetchSite: "same-origin" }, BASE), false);
    assert.equal(consentOriginOk({ secFetchSite: "same-origin" }, BASE), true);
    assert.equal(consentOriginOk({ secFetchSite: "same-site" }, BASE), true);
    assert.equal(consentOriginOk({ secFetchSite: "cross-site" }, BASE), false);
    assert.equal(consentOriginOk({}, BASE), false);
    const secure = consentCookieHeader("abc", true);
    assert.match(secure, /SameSite=Lax/);
    assert.match(secure, /HttpOnly/);
    assert.match(secure, /Path=\/oauth/);
    assert.match(secure, /Secure/);
    assert.doesNotMatch(consentCookieHeader("abc", false), /Secure/);

    const port = await freePort();
    const baseUrl = `http://127.0.0.1:${port}`;
    const config = loadConfig({
      PORT: String(port),
      HOST: "127.0.0.1",
      PUBLIC_BASE_URL: baseUrl,
      GITHUB_CLIENT_ID: "http-github-id",
      GITHUB_CLIENT_SECRET: "http-github-secret",
      GITHUB_AUTHORIZE_URL: "https://github.example/authorize",
      OAUTH_PUBLIC_CLIENT_ID: "cursor-public",
      JWT_SECRET: "unit-test-jwt-secret",
    });
    const database = createMemoryDatabase();
    const app = createApp({
      config,
      catalog: emptyCatalog(),
      projects: createProjectStore(database.projects),
      auth: createAuthService(config, { refreshTokens: database.refreshTokens, clients: database.oauthClients }),
    });
    const server = await listen(app, port);
    try {
      const challenge = createHash("sha256").update("n".repeat(50)).digest("base64url");
      const authorize = new URL("/oauth/authorize", baseUrl);
      authorize.searchParams.set("response_type", "code");
      authorize.searchParams.set("client_id", "cursor-public");
      authorize.searchParams.set("redirect_uri", REDIRECT);
      authorize.searchParams.set("code_challenge", challenge);
      authorize.searchParams.set("code_challenge_method", "S256");
      authorize.searchParams.set("state", "browser-state");
      authorize.searchParams.set("scope", "projects");
      authorize.searchParams.set("resource", `${baseUrl}/mcp`);
      const page = await fetch(authorize, { redirect: "manual" });
      assert.equal(page.status, 200);
      const html = await page.text();
      assert.match(html, /read:user/);
      assert.match(html, /projects/);
      assert.match(page.headers.get("content-security-policy") ?? "", /frame-ancestors 'none'/);
      assert.equal(page.headers.get("x-frame-options"), "DENY");
      const setCookie = page.headers.get("set-cookie") ?? "";
      assert.match(setCookie, /SameSite=Lax/);
      assert.match(setCookie, /HttpOnly/);
      assert.doesNotMatch(setCookie, /Secure/);
      const cookie = setCookie.split(";")[0] ?? "";
      const state = /name="state" value="([^"]+)"/.exec(html)?.[1] ?? "";
      assert.ok(state);
      assert.equal(html.includes(cookie.slice(cookie.indexOf("=") + 1)), false);

      const bare = await postConsent(baseUrl, state, { origin: baseUrl });
      assert.equal(bare.status, 400);
      assert.equal(bare.headers.get("location"), null);

      const cross = await postConsent(baseUrl, state, { origin: "https://evil.example", cookie });
      assert.equal(cross.status, 400);
      assert.equal(cross.headers.get("location"), null);

      const ok = await postConsent(baseUrl, state, { origin: baseUrl, cookie });
      assert.equal(ok.status, 302);
      const location = ok.headers.get("location") ?? "";
      assert.match(location, /github\.example\/authorize/);
      assert.equal(new URL(location).searchParams.get("scope"), "read:user");
      assert.notEqual(new URL(location).searchParams.get("state"), state);

      const callback = new URL("/oauth/github/callback", baseUrl);
      callback.searchParams.set("code", "not-used");
      callback.searchParams.set("state", new URL(location).searchParams.get("state") ?? "");
      const missed = await fetch(callback, { redirect: "manual" });
      assert.equal(missed.status, 400);
      assert.equal(missed.headers.get("location"), null);
    } finally {
      await closeServer(server);
    }
  });
});

describe("postgres oauth clients", () => {
  it("round-trips a dynamic client through the postgres repository", async () => {
    assert.match(databaseSchemaSql, /CREATE TABLE IF NOT EXISTS oauth_clients/);
    assert.match(databaseSchemaSql, /client_id text PRIMARY KEY/);
    assert.match(databaseSchemaSql, /client_name text/);
    assert.match(databaseSchemaSql, /redirect_uris jsonb NOT NULL/);
    assert.match(databaseSchemaSql, /expires_at timestamptz NOT NULL/);

    const table = new Map<string, Record<string, unknown>>();
    const sql: string[] = [];
    const db = {
      async query(text: string, values: unknown[] = []) {
        sql.push(text);
        if (text.includes("INSERT INTO oauth_clients")) {
          table.set(String(values[0]), {
            client_id: values[0],
            client_name: values[1],
            redirect_uris: JSON.parse(String(values[2])),
            expires_at: values[3],
          });
          return { rows: [] };
        }
        if (text.includes("FROM oauth_clients")) {
          const row = table.get(String(values[0]));
          return { rows: row ? [row] : [] };
        }
        throw new Error(`unexpected sql: ${text}`);
      },
    };
    const expiresAt = Date.UTC(2026, 5, 2);
    const repository = createOauthClientRepository(db);
    await repository.save({
      clientId: "pub_saved",
      clientName: "desk",
      redirectUris: [REDIRECT, "https://client.example/cb"],
      expiresAt,
    });
    const again = createOauthClientRepository(db);
    const found = await again.find("pub_saved");
    assert.equal(found?.clientId, "pub_saved");
    assert.equal(found?.clientName, "desk");
    assert.deepEqual(found?.redirectUris, [REDIRECT, "https://client.example/cb"]);
    assert.equal(found?.expiresAt, expiresAt);
    assert.equal(await again.find("pub_missing"), null);
    assert.match(sql[0] ?? "", /INSERT INTO oauth_clients/);
    assert.match(sql[0] ?? "", /client_name/);
    assert.match(sql[0] ?? "", /redirect_uris/);
    assert.match(sql[0] ?? "", /expires_at/);
    assert.match(sql[1] ?? "", /FROM oauth_clients/);
  });
});

async function consented(
  auth: ReturnType<typeof createAuthService>,
  query: Record<string, string | undefined>,
): Promise<{ location: string; browserToken: string }> {
  const started = await auth.startAuthorize(query);
  assert.equal(started.type, "html");
  if (started.type !== "html") throw new Error("expected a consent page");
  assert.match(started.body, /projects/);
  assert.match(started.body, /read:user/);
  assert.match(started.body, /127\.0\.0\.1:8765\/callback/);
  if (query.client_id) assert.match(started.body, new RegExp(query.client_id.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")));
  const state = /name="state" value="([^"]+)"/.exec(started.body)?.[1] ?? "";
  assert.ok(state);
  const confirmed = auth.confirmConsent(state, { browserToken: started.browserToken, originOk: true });
  assert.equal(confirmed.type, "redirect");
  if (confirmed.type !== "redirect") throw new Error("expected GitHub");
  assert.notEqual(new URL(confirmed.location).searchParams.get("state"), state);
  return { location: confirmed.location, browserToken: started.browserToken };
}

function postConsent(
  baseUrl: string,
  state: string,
  headers: { origin?: string; cookie?: string },
): Promise<Response> {
  const requestHeaders: Record<string, string> = { "content-type": "application/x-www-form-urlencoded" };
  if (headers.origin) requestHeaders.origin = headers.origin;
  if (headers.cookie) requestHeaders.cookie = headers.cookie;
  return fetch(new URL("/oauth/consent", baseUrl), {
    method: "POST",
    headers: requestHeaders,
    body: new URLSearchParams({ state, decision: "allow" }),
    redirect: "manual",
  });
}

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
    server.once("listening", () => resolve(server));
  });
}

function closeServer(server: Server): Promise<void> {
  return new Promise((resolve, reject) => {
    server.close((error) => (error ? reject(error) : resolve()));
  });
}

function service() {
  return createAuthService(
    loadConfig({
      PUBLIC_BASE_URL: BASE,
      GITHUB_CLIENT_ID: "github-id-example",
      GITHUB_CLIENT_SECRET: "github-secret-example",
      GITHUB_AUTHORIZE_URL: "https://github.example/authorize",
      OAUTH_PUBLIC_CLIENT_ID: "cursor-public",
      JWT_SECRET: "unit-test-jwt-secret",
    }),
  );
}
