import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { describe, it } from "node:test";
import { loadConfig } from "../../src/config.js";
import { createMemoryDatabase } from "../../src/db/memory.js";
import { ACCOUNT_TTL_MS } from "../../src/auth/ttl.js";
import { exchangeGithubCode, GITHUB_CALLBACK_PATH } from "../../src/auth/github.js";
import { SignJWT } from "jose";
import { authorizationServerMetadata, protectedResourceMetadata } from "../../src/auth/metadata.js";
import { createAuthService } from "../../src/auth/service.js";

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

  it("SPEC-18 registers a public client and rejects a non-loopback http redirect", () => {
    const auth = service();
    const created = auth.register({
      client_name: "playground",
      redirect_uris: [REDIRECT],
      grant_types: ["authorization_code", "refresh_token"],
      response_types: ["code"],
      token_endpoint_auth_method: "none",
    });
    assert.equal(created.status, 201);
    assert.equal(created.body.token_endpoint_auth_method, "none");
    assert.equal(typeof created.body.client_id, "string");

    const rejected = auth.register({
      redirect_uris: ["http://example.com/cb"],
      token_endpoint_auth_method: "none",
    });
    assert.equal(rejected.status, 400);
  });

  it("SPEC-19 rejects plain PKCE", () => {
    const auth = service();
    const started = auth.startAuthorize({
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
    const github = new URL(
      consented(auth, {
        response_type: "code",
        client_id: "cursor-public",
        redirect_uri: REDIRECT,
        code_challenge: challenge,
        code_challenge_method: "S256",
        state: "client-state",
        scope: "projects",
        resource: `${BASE}/mcp`,
      }),
    );
    assert.equal(github.searchParams.get("scope"), "read:user");
    assert.match(github.searchParams.get("redirect_uri") ?? "", new RegExp(`${GITHUB_CALLBACK_PATH}$`));

    const finished = auth.finishLogin(github.searchParams.get("state") ?? "", {
      userId: "4242",
      login: "playground",
    });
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

    const again = consented(auth, {
      response_type: "code",
      client_id: "cursor-public",
      redirect_uri: REDIRECT,
      code_challenge: challenge,
      code_challenge_method: "S256",
      state: "client-state-2",
      resource: `${BASE}/mcp`,
    });
    const second = auth.finishLogin(new URL(again).searchParams.get("state") ?? "", {
      userId: "4242",
      login: "playground",
    });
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
    const started = auth.startAuthorize({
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

  it("expires a dynamic client after seven days and keeps the configured public client", () => {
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
    const created = auth.register({
      redirect_uris: [REDIRECT],
      token_endpoint_auth_method: "none",
      client_name: "week-old",
    });
    assert.equal(created.status, 201);
    const clientId = String(created.body.client_id);
    const challenge = createHash("sha256").update("d".repeat(50)).digest("base64url");
    const fresh = auth.startAuthorize({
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
    const expired = auth.startAuthorize({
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
    const pub = auth.startAuthorize({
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
    const github = consented(first, {
      response_type: "code",
      client_id: "cursor-public",
      redirect_uri: REDIRECT,
      code_challenge: challenge,
      code_challenge_method: "S256",
      state: "persist",
      resource: `${BASE}/mcp`,
    });
    const finished = first.finishLogin(new URL(github).searchParams.get("state") ?? "", {
      userId: "7",
      login: "kept",
    });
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
});

function consented(
  auth: ReturnType<typeof createAuthService>,
  query: Record<string, string | undefined>,
): string {
  const started = auth.startAuthorize(query);
  assert.equal(started.type, "html");
  if (started.type !== "html") throw new Error("expected a consent page");
  assert.match(started.body, /projects/);
  assert.match(started.body, /127\.0\.0\.1:8765\/callback/);
  if (query.client_id) assert.match(started.body, new RegExp(query.client_id.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")));
  const state = /name="state" value="([^"]+)"/.exec(started.body)?.[1] ?? "";
  assert.ok(state);
  const confirmed = auth.confirmConsent(state);
  assert.equal(confirmed.type, "redirect");
  if (confirmed.type !== "redirect") throw new Error("expected GitHub");
  return confirmed.location;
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
