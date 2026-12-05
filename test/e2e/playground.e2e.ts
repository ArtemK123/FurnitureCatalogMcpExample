import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { createServer } from "node:net";
import { after, before, describe, it } from "node:test";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { githubStubMarkers, startGithubStub } from "./github-stub.js";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const entry = path.join(root, "dist", "index.js");

describe("configured playground", { timeout: 90_000 }, () => {
  let baseUrl = "";
  let logs = () => "";
  let stop = async () => {};
  let clientId = "";

  before(async () => {
    const stub = await startGithubStub();
    const started = await startEntry({
      GITHUB_CLIENT_ID: "e2e-github-id",
      GITHUB_CLIENT_SECRET: "e2e-not-a-real-github-secret",
      GITHUB_AUTHORIZE_URL: `${stub.url}/authorize`,
      GITHUB_TOKEN_URL: `${stub.url}/access_token`,
      GITHUB_USER_URL: `${stub.url}/user`,
      JWT_SECRET: "e2e-jwt-secret",
      OAUTH_PUBLIC_CLIENT_ID: "e2e-public-client",
    });
    baseUrl = started.baseUrl;
    logs = started.logs;
    const stubClose = stub.close;
    const serverStop = started.stop;
    stop = async () => {
      await serverStop();
      await stubClose();
    };
  });

  after(async () => {
    await stop();
  });

  it("SPEC-22 answers /health", async () => {
    const response = await fetch(new URL("/health", baseUrl));
    assert.equal(response.status, 200);
    const body = (await response.json()) as { ok?: boolean; signInConfigured?: boolean; revision?: string };
    assert.equal(body.ok, true);
    assert.equal(body.signInConfigured, true);
    assert.equal(body.revision, "e2e-revision");
  });

  it("SPEC-16 and SPEC-17 serve discovery over HTTP", async () => {
    const resource = await fetch(new URL("/.well-known/oauth-protected-resource", baseUrl));
    assert.equal(resource.status, 200);
    const resourceBody = (await resource.json()) as { resource?: string; authorization_servers?: string[] };
    assert.equal(resourceBody.resource, `${baseUrl}/mcp`);
    assert.deepEqual(resourceBody.authorization_servers, [baseUrl]);

    const byPath = await fetch(new URL("/.well-known/oauth-protected-resource/mcp", baseUrl));
    assert.equal(byPath.status, 200);

    const server = await fetch(new URL("/.well-known/oauth-authorization-server", baseUrl));
    const metadata = (await server.json()) as {
      registration_endpoint?: string;
      code_challenge_methods_supported?: string[];
      token_endpoint?: string;
      authorization_response_iss_parameter_supported?: boolean;
    };
    assert.equal(metadata.registration_endpoint, `${baseUrl}/oauth/register`);
    assert.equal(metadata.token_endpoint, `${baseUrl}/oauth/token`);
    assert.deepEqual(metadata.code_challenge_methods_supported, ["S256"]);
    assert.equal(metadata.authorization_response_iss_parameter_supported, true);
  });

  it("SPEC-18 registers a public OAuth client", async () => {
    const response = await fetch(new URL("/oauth/register", baseUrl), {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        client_name: "playground-e2e",
        redirect_uris: ["http://127.0.0.1:8765/callback"],
        token_endpoint_auth_method: "none",
        grant_types: ["authorization_code", "refresh_token"],
        response_types: ["code"],
      }),
    });
    assert.equal(response.status, 201);
    const body = (await response.json()) as { client_id?: string; token_endpoint_auth_method?: string };
    assert.equal(body.token_endpoint_auth_method, "none");
    assert.equal(typeof body.client_id, "string");
    clientId = body.client_id ?? "";
  });

  it("SPEC-01 lists the six tools on POST /mcp", async () => {
    const init = await postMcp(baseUrl, {
      jsonrpc: "2.0",
      id: 1,
      method: "initialize",
      params: {
        protocolVersion: "2025-11-25",
        capabilities: {},
        clientInfo: { name: "furniture-playground-e2e", version: "0.1.0" },
      },
    });
    assert.equal(init.status, 200);
    const initBody = init.body as { result?: { serverInfo?: { name?: string } } };
    assert.equal(initBody.result?.serverInfo?.name, "furniture-catalog");

    const listed = await postMcp(baseUrl, { jsonrpc: "2.0", id: 2, method: "tools/list" });
    assert.equal(listed.status, 200);
    const tools =
      (listed.body as { result?: { tools?: Array<{ name?: string; outputSchema?: { type?: string; properties?: Record<string, unknown> }; inputSchema?: { properties?: Record<string, unknown> } }> } })
        .result?.tools ?? [];
    assert.deepEqual(
      tools.map((tool) => tool.name).sort(),
      ["find_furniture", "get_furniture", "project_add", "project_list", "project_remove", "project_total"],
    );
    for (const tool of tools) {
      assert.equal(tool.outputSchema?.type, "object", tool.name);
    }
    const detail = tools.find((tool) => tool.name === "get_furniture");
    assert.ok(detail?.inputSchema?.properties?.id);
    assert.ok(detail?.inputSchema?.properties?.handle);
  });

  it("SPEC-03 SPEC-04 SPEC-15 SPEC-23 searches the live catalog without a token", async () => {
    const open = await toolJson<{
      items: Array<{ id: string; title: string; priceUsd: string; imageUrl: string | null; reason: string; available: boolean }>;
      total: number;
      truncated: boolean;
      withheld: boolean;
    }>(baseUrl, "find_furniture", { keyword: "lamp" });
    assert.ok(open.items.length > 0, "expected the mock catalog to return a lamp");
    assert.equal(typeof open.total, "number");
    assert.ok(open.total >= open.items.length);
    assert.equal(typeof open.truncated, "boolean");
    assert.equal(typeof open.withheld, "boolean");
    for (const item of open.items) {
      assert.match(item.priceUsd, /^\d+\.\d{2}$/);
      assert.match(item.reason, /USD/);
      assert.equal(typeof item.available, "boolean");
      assert.equal(typeof item.title, "string");
    }
    const cheapest = Math.min(...open.items.map((item) => Number(item.priceUsd)));
    assert.ok(cheapest > 1);
    const capped = await toolJson<{ items: Array<{ priceUsd: string }> }>(baseUrl, "find_furniture", {
      keyword: "lamp",
      maxPrice: cheapest - 1,
    });
    assert.ok(capped.items.length < open.items.length);
    for (const item of capped.items) assert.ok(Number(item.priceUsd) <= cheapest - 1);
  });

  it("SPEC-05 gets one live piece by id", async () => {
    const open = await toolJson<{ items: Array<{ id: string; title: string }> }>(baseUrl, "find_furniture", {
      keyword: "lamp",
      limit: 1,
    });
    const id = open.items[0]?.id;
    assert.ok(id);
    const detail = await toolJson<{
      title: string;
      description: string;
      availableForSale: boolean;
      imageUrl: string | null;
      variants: unknown[];
      priceUsd: string;
    }>(baseUrl, "get_furniture", { id });
    assert.equal(detail.title, open.items[0]?.title);
    assert.equal(typeof detail.description, "string");
    assert.equal(typeof detail.availableForSale, "boolean");
    assert.ok(detail.imageUrl?.startsWith("https://"));
    assert.ok(Array.isArray(detail.variants));
    assert.match(detail.priceUsd, /^\d+\.\d{2}$/);
  });

  it("rejects get_furniture when neither id nor handle is sent", async () => {
    const response = await postMcp(baseUrl, {
      jsonrpc: "2.0",
      id: 11,
      method: "tools/call",
      params: { name: "get_furniture", arguments: {} },
    });
    assert.match(JSON.stringify(response.body), /id or a handle/i);
  });

  it("SPEC-11 returns 401 for a project tool with no token", async () => {
    const response = await postMcp(baseUrl, {
      jsonrpc: "2.0",
      id: 3,
      method: "tools/call",
      params: { name: "project_list", arguments: {} },
    });
    assert.equal(response.status, 401);
    const header = response.wwwAuthenticate;
    assert.match(header, /resource_metadata=/);
    assert.match(header, /oauth-protected-resource/);
    assert.match(header, /scope="projects"/);
  });

  it("SPEC-19 rejects PKCE plain on the authorize endpoint", async () => {
    const url = authorizeUrl(baseUrl, clientId, { method: "plain", challenge: "a".repeat(50) });
    const response = await fetch(url, { redirect: "manual" });
    assert.equal(response.status, 302);
    const location = new URL(response.headers.get("location") ?? "http://127.0.0.1/missing");
    assert.equal(location.searchParams.get("error"), "invalid_request");
    assert.equal(location.searchParams.get("iss"), baseUrl);
  });

  it("rejects authorize and token calls that omit resource", async () => {
    const url = authorizeUrl(baseUrl, clientId, {
      method: "S256",
      challenge: createHash("sha256").update("d".repeat(50)).digest("base64url"),
    });
    url.searchParams.delete("resource");
    const response = await fetch(url, { redirect: "manual" });
    assert.equal(response.status, 302);
    const location = new URL(response.headers.get("location") ?? "http://127.0.0.1/missing");
    assert.equal(location.searchParams.get("error"), "invalid_target");
    assert.equal(location.searchParams.get("iss"), baseUrl);

    const token = await fetch(new URL("/oauth/token", baseUrl), {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        grant_type: "authorization_code",
        code: "missing-resource",
        redirect_uri: "http://127.0.0.1:8765/callback",
        client_id: clientId,
        code_verifier: "h".repeat(50),
      }),
    });
    assert.equal(token.status, 400);
    const body = (await token.json()) as { error?: string };
    assert.equal(body.error, "invalid_target");
  });

  it("SPEC-21 shows consent, then continues to the pre-registered public client", async () => {
    const url = authorizeUrl(baseUrl, "e2e-public-client", {
      method: "S256",
      challenge: createHash("sha256").update("d".repeat(50)).digest("base64url"),
    });
    const approved = await approveConsent(baseUrl, url);
    assert.match(approved.html, /e2e-public-client/);
    assert.match(approved.html, /127\.0\.0\.1:8765\/callback/);
    assert.match(approved.html, /projects/);
    assert.match(approved.html, /read:user/);
    const location = approved.location;
    assert.match(location, /\/authorize/);
    assert.match(new URL(location).searchParams.get("redirect_uri") ?? "", /\/oauth\/github\/callback$/);
    assert.equal(new URL(location).searchParams.get("scope"), "read:user");
    assert.notEqual(new URL(location).searchParams.get("state"), approved.formState);
  });

  it("rejects consent approval without the browser cookie", async () => {
    const url = authorizeUrl(baseUrl, "e2e-public-client", {
      method: "S256",
      challenge: createHash("sha256").update("p".repeat(50)).digest("base64url"),
    });
    const consent = await fetch(url, { redirect: "manual" });
    assert.equal(consent.status, 200);
    const html = await consent.text();
    assert.match(html, /read:user/);
    const state = /name="state" value="([^"]+)"/.exec(html)?.[1] ?? "";
    const response = await fetch(new URL("/oauth/consent", baseUrl), {
      method: "POST",
      headers: {
        "content-type": "application/x-www-form-urlencoded",
        origin: new URL(baseUrl).origin,
      },
      body: new URLSearchParams({ state, decision: "allow" }),
      redirect: "manual",
    });
    assert.equal(response.status, 400);
    assert.equal(response.headers.get("location"), null);
    const body = (await response.json()) as { error?: string };
    assert.equal(body.error, "invalid_request");
  });

  it("rejects a cross-site consent post", async () => {
    const url = authorizeUrl(baseUrl, "e2e-public-client", {
      method: "S256",
      challenge: createHash("sha256").update("q".repeat(50)).digest("base64url"),
    });
    const consent = await fetch(url, { redirect: "manual" });
    assert.equal(consent.status, 200);
    const html = await consent.text();
    const state = /name="state" value="([^"]+)"/.exec(html)?.[1] ?? "";
    const response = await fetch(new URL("/oauth/consent", baseUrl), {
      method: "POST",
      headers: {
        "content-type": "application/x-www-form-urlencoded",
        origin: "https://evil.example",
        cookie: browserCookie(consent),
      },
      body: new URLSearchParams({ state, decision: "allow" }),
      redirect: "manual",
    });
    assert.equal(response.status, 400);
    assert.equal(response.headers.get("location"), null);
  });

  it("SPEC-07 SPEC-08 SPEC-09 SPEC-10 SPEC-14 SPEC-20 SPEC-25 SPEC-26 SPEC-28 signs in and totals a project", async () => {
    const bad = await login(baseUrl, clientId, "e".repeat(50));
    const burned = await fetch(new URL("/oauth/token", baseUrl), {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        grant_type: "authorization_code",
        code: bad.code,
        redirect_uri: "http://127.0.0.1:8765/callback",
        client_id: clientId,
        code_verifier: "f".repeat(50),
        resource: `${baseUrl}/mcp`,
      }),
    });
    assert.equal(burned.status, 400);
    const burnedBody = (await burned.json()) as { access_token?: string };
    assert.equal(burnedBody.access_token, undefined);

    const session = await login(baseUrl, clientId, "g".repeat(50));
    const tokenResponse = await fetch(new URL("/oauth/token", baseUrl), {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        grant_type: "authorization_code",
        code: session.code,
        redirect_uri: "http://127.0.0.1:8765/callback",
        client_id: clientId,
        code_verifier: session.verifier,
        resource: `${baseUrl}/mcp`,
      }),
    });
    assert.equal(tokenResponse.status, 200);
    const token = (await tokenResponse.json()) as {
      access_token?: string;
      refresh_token?: string;
      expires_in?: number;
      token_type?: string;
    };
    assert.equal(token.expires_in, 900);
    assert.equal(token.token_type, "Bearer");
    assert.equal(typeof token.access_token, "string");
    const accessToken = token.access_token ?? "";
    assert.equal(accessToken.includes(githubStubMarkers.token), false);
    assert.equal(JSON.stringify(token).includes(githubStubMarkers.token), false);
    const payload = JSON.parse(Buffer.from(accessToken.split(".")[1] ?? "", "base64url").toString("utf8")) as {
      sub?: string;
      login?: string;
      exp?: number;
      iat?: number;
    };
    assert.equal(payload.sub, "4242");
    assert.equal(payload.login, "playground");
    assert.ok(payload.exp != null && payload.iat != null && payload.exp - payload.iat === 900);

    const empty = await toolJson<{ items: unknown[]; userId: string; login: string }>(
      baseUrl,
      "project_list",
      {},
      accessToken,
    );
    assert.deepEqual(empty.items, []);
    assert.equal(empty.userId, "4242");
    assert.equal(empty.login, "playground");

    const found = await toolJson<{ items: Array<{ id: string; priceUsd: string }> }>(baseUrl, "find_furniture", {
      keyword: "lamp",
      limit: 1,
    });
    const piece = found.items[0];
    assert.ok(piece);
    const added = await toolJson<{
      userId: string;
      login: string;
      item: { quantity: number; priceUsd: string; lineUsd: string };
    }>(baseUrl, "project_add", { id: piece.id, quantity: 4 }, accessToken);
    assert.equal(added.userId, "4242");
    assert.equal(added.login, "playground");
    assert.equal(added.item.quantity, 4);
    assert.equal(added.item.lineUsd, lineAmount(added.item.priceUsd, 4));
    const listed = await toolJson<{ userId: string; items: Array<{ id: string; priceUsd: string; quantity: number }> }>(
      baseUrl,
      "project_list",
      {},
      accessToken,
    );
    assert.equal(listed.userId, "4242");
    assert.equal(listed.items.length, 1);
    assert.equal(listed.items[0]?.id, piece.id);
    assert.equal(listed.items[0]?.quantity, 4);
    const total = await toolJson<{ currency: string; amount: string; userId: string }>(
      baseUrl,
      "project_total",
      {},
      accessToken,
    );
    assert.equal(total.userId, "4242");
    assert.equal(total.currency, "USD");
    assert.equal(total.amount, lineAmount(piece.priceUsd, 4));
    await toolJson(baseUrl, "project_remove", { id: piece.id }, accessToken);
    const afterRemove = await toolJson<{ items: unknown[] }>(baseUrl, "project_list", {}, accessToken);
    assert.deepEqual(afterRemove.items, []);

    const refreshed = await fetch(new URL("/oauth/token", baseUrl), {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        grant_type: "refresh_token",
        refresh_token: token.refresh_token ?? "",
        client_id: clientId,
        resource: `${baseUrl}/mcp`,
      }),
    });
    assert.equal(refreshed.status, 200);
    const next = (await refreshed.json()) as { access_token?: string; refresh_token?: string };
    assert.equal(typeof next.access_token, "string");
    assert.notEqual(next.access_token, accessToken);
    const still = await toolJson<{ items: unknown[] }>(baseUrl, "project_list", {}, next.access_token);
    assert.deepEqual(still.items, []);

    const reused = await fetch(new URL("/oauth/token", baseUrl), {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        grant_type: "refresh_token",
        refresh_token: token.refresh_token ?? "",
        client_id: clientId,
        resource: `${baseUrl}/mcp`,
      }),
    });
    assert.equal(reused.status, 400);
    const successor = await fetch(new URL("/oauth/token", baseUrl), {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        grant_type: "refresh_token",
        refresh_token: next.refresh_token ?? "",
        client_id: clientId,
        resource: `${baseUrl}/mcp`,
      }),
    });
    assert.equal(successor.status, 400);

    const written = logs();
    assert.equal(written.includes(githubStubMarkers.token), false);
    assert.equal(written.includes(githubStubMarkers.code), false);
  });
});

describe("unconfigured playground", { timeout: 90_000 }, () => {
  let baseUrl = "";
  let stop = async () => {};

  before(async () => {
    const started = await startEntry({
      GITHUB_CLIENT_ID: "",
      GITHUB_CLIENT_SECRET: "",
      JWT_SECRET: "e2e-jwt-secret",
    });
    baseUrl = started.baseUrl;
    stop = started.stop;
  });

  after(async () => {
    await stop();
  });

  it("SPEC-12 search works and project tools say sign-in is not configured", async () => {
    const health = await fetch(new URL("/health", baseUrl));
    const healthBody = (await health.json()) as { signInConfigured?: boolean; revision?: string };
    assert.equal(healthBody.signInConfigured, false);
    assert.equal(healthBody.revision, "e2e-revision");

    const found = await toolJson<{ items: unknown[] }>(baseUrl, "find_furniture", { keyword: "lamp", limit: 1 });
    assert.ok(found.items.length > 0);

    const project = await postMcp(baseUrl, {
      jsonrpc: "2.0",
      id: 4,
      method: "tools/call",
      params: { name: "project_list", arguments: {} },
    });
    assert.equal(project.status, 200);
    const body = project.body as { result?: { isError?: boolean; content?: Array<{ text?: string }> } };
    assert.equal(body.result?.isError, true);
    assert.match(body.result?.content?.[0]?.text ?? "", /Sign-in is not configured/);
    assert.match(body.result?.content?.[0]?.text ?? "", /Search still works/);
  });
});

async function startEntry(extra: Record<string, string>): Promise<{
  baseUrl: string;
  logs: () => string;
  stop: () => Promise<void>;
}> {
  const port = await freePort();
  const baseUrl = `http://127.0.0.1:${port}`;
  let output = "";
  const child = spawn(process.execPath, [entry], {
    cwd: root,
    env: {
      ...process.env,
      PORT: String(port),
      HOST: "127.0.0.1",
      PUBLIC_BASE_URL: baseUrl,
      GIT_SHA: "e2e-revision",
      ...extra,
    },
    stdio: ["ignore", "pipe", "pipe"],
    windowsHide: true,
  });
  child.stdout?.on("data", (chunk: Buffer) => {
    output += chunk.toString("utf8");
  });
  child.stderr?.on("data", (chunk: Buffer) => {
    output += chunk.toString("utf8");
  });
  let exitCode: number | null = null;
  child.once("exit", (code) => {
    exitCode = code;
  });
  try {
    await waitForHealth(baseUrl, () => exitCode, () => output);
  } catch (error) {
    await stopChild(child);
    throw error;
  }
  return {
    baseUrl,
    logs: () => output,
    stop: async () => {
      await stopChild(child);
    },
  };
}

function lineAmount(priceUsd: string, quantity: number): string {
  const [whole, fraction = "00"] = priceUsd.split(".");
  const cents = Number(whole) * 100 + Number(fraction.padEnd(2, "0").slice(0, 2));
  const total = cents * quantity;
  return `${Math.floor(total / 100)}.${String(total % 100).padStart(2, "0")}`;
}

async function waitForHealth(baseUrl: string, exitCode: () => number | null, logs: () => string): Promise<void> {
  const deadline = Date.now() + 15_000;
  let last = "";
  while (Date.now() < deadline) {
    if (exitCode() !== null) break;
    try {
      const response = await fetch(new URL("/health", baseUrl));
      if (response.ok) return;
      last = `status ${response.status}`;
    } catch (error) {
      last = error instanceof Error ? error.message : "fetch failed";
    }
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
  throw new Error(`server did not become healthy (${last})\n${logs()}`);
}

async function stopChild(child: ChildProcess): Promise<void> {
  if (child.exitCode !== null || child.signalCode !== null) return;
  child.kill();
  await new Promise<void>((resolve) => {
    const timer = setTimeout(() => {
      child.kill("SIGKILL");
      resolve();
    }, 3_000);
    child.once("exit", () => {
      clearTimeout(timer);
      resolve();
    });
  });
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

function authorizeUrl(
  baseUrl: string,
  oauthClientId: string,
  pkce: { method: string; challenge: string },
): URL {
  const url = new URL("/oauth/authorize", baseUrl);
  url.searchParams.set("response_type", "code");
  url.searchParams.set("client_id", oauthClientId);
  url.searchParams.set("redirect_uri", "http://127.0.0.1:8765/callback");
  url.searchParams.set("code_challenge", pkce.challenge);
  url.searchParams.set("code_challenge_method", pkce.method);
  url.searchParams.set("state", randomBytes(8).toString("base64url"));
  url.searchParams.set("scope", "projects");
  url.searchParams.set("resource", `${baseUrl}/mcp`);
  return url;
}

function browserCookie(response: Response): string {
  const lines = typeof response.headers.getSetCookie === "function" ? response.headers.getSetCookie() : [];
  const raw = lines.find((line) => line.startsWith("oauth_browser=")) ?? response.headers.get("set-cookie") ?? "";
  assert.match(raw, /oauth_browser=/);
  assert.match(raw, /SameSite=Lax/);
  assert.match(raw, /HttpOnly/);
  const pair = /^oauth_browser=[^;]*/.exec(raw)?.[0] ?? "";
  assert.ok(pair);
  return pair;
}

async function approveConsent(
  baseUrl: string,
  authorize: URL,
): Promise<{ html: string; location: string; cookie: string; formState: string }> {
  const consent = await fetch(authorize, { redirect: "manual" });
  assert.equal(consent.status, 200);
  assert.match(consent.headers.get("content-security-policy") ?? "", /frame-ancestors 'none'/);
  assert.equal(consent.headers.get("x-frame-options"), "DENY");
  const html = await consent.text();
  const cookie = browserCookie(consent);
  const formState = /name="state" value="([^"]+)"/.exec(html)?.[1] ?? "";
  assert.ok(formState);
  const response = await fetch(new URL("/oauth/consent", baseUrl), {
    method: "POST",
    headers: {
      "content-type": "application/x-www-form-urlencoded",
      origin: new URL(baseUrl).origin,
      cookie,
    },
    body: new URLSearchParams({ state: formState, decision: "allow" }),
    redirect: "manual",
  });
  assert.equal(response.status, 302);
  const location = response.headers.get("location") ?? "";
  assert.notEqual(new URL(location).searchParams.get("state"), formState);
  return { html, location, cookie, formState };
}

async function login(
  baseUrl: string,
  oauthClientId: string,
  verifier: string,
): Promise<{ code: string; verifier: string }> {
  const challenge = createHash("sha256").update(verifier).digest("base64url");
  const state = randomBytes(8).toString("base64url");
  const url = new URL("/oauth/authorize", baseUrl);
  url.searchParams.set("response_type", "code");
  url.searchParams.set("client_id", oauthClientId);
  url.searchParams.set("redirect_uri", "http://127.0.0.1:8765/callback");
  url.searchParams.set("code_challenge", challenge);
  url.searchParams.set("code_challenge_method", "S256");
  url.searchParams.set("state", state);
  url.searchParams.set("resource", `${baseUrl}/mcp`);

  const approved = await approveConsent(baseUrl, url);
  assert.match(approved.html, /projects/);
  assert.match(approved.html, /read:user/);
  assert.match(approved.html, /127\.0\.0\.1:8765\/callback/);
  const idp = approved.location;
  assert.ok(idp);
  const idpUrl = new URL(idp);
  assert.equal(idpUrl.pathname, "/authorize");
  assert.match(idpUrl.searchParams.get("redirect_uri") ?? "", /\/oauth\/github\/callback$/);

  const toCallback = await fetch(idp, { redirect: "manual" });
  assert.equal(toCallback.status, 302);
  const callback = toCallback.headers.get("location");
  assert.ok(callback);
  assert.match(callback, /\/oauth\/github\/callback/);

  const back = await fetch(callback, { redirect: "manual", headers: { cookie: approved.cookie } });
  assert.equal(back.status, 302);
  const client = new URL(back.headers.get("location") ?? "http://127.0.0.1/missing");
  assert.equal(client.searchParams.get("state"), state);
  assert.equal(client.searchParams.get("iss"), baseUrl);
  const code = client.searchParams.get("code");
  assert.ok(code);
  return { code, verifier };
}

async function toolJson<T>(baseUrl: string, name: string, args: Record<string, unknown>, token?: string): Promise<T> {
  const response = await postMcp(
    baseUrl,
    { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } },
    token,
  );
  assert.equal(response.status, 200, JSON.stringify(response.body));
  const body = response.body as {
    result?: { isError?: boolean; content?: Array<{ text?: string }>; structuredContent?: unknown };
    error?: { message?: string };
  };
  assert.equal(body.error, undefined);
  assert.notEqual(body.result?.isError, true, body.result?.content?.[0]?.text);
  const text = body.result?.content?.[0]?.text;
  assert.equal(typeof text, "string");
  const parsed = JSON.parse(text ?? "{}") as T;
  assert.deepEqual(body.result?.structuredContent, parsed);
  return parsed;
}

async function postMcp(
  baseUrl: string,
  message: unknown,
  token?: string,
): Promise<{ status: number; body: unknown; wwwAuthenticate: string }> {
  const headers: Record<string, string> = {
    accept: "application/json, text/event-stream",
    "content-type": "application/json",
    "mcp-protocol-version": "2025-11-25",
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
