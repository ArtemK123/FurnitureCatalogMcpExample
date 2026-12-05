import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { decideMcpAccess, wwwAuthenticate } from "../../src/http/access.js";
import { verifyPkce } from "../../src/auth/pkce.js";
import { createHash } from "node:crypto";

describe("mcp access", () => {
  it("SPEC-11 answers 401 for a project tool when sign-in is configured and no token is sent", async () => {
    const decision = await decideMcpAccess({
      authorizationHeader: undefined,
      body: { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "project_list" } },
      signInConfigured: true,
      verify: async () => null,
    });
    assert.equal(decision.ok, false);
    if (!decision.ok) assert.equal(decision.error, "sign_in_required");
    const header = wwwAuthenticate("http://127.0.0.1:3000");
    assert.match(header, /resource_metadata=/);
    assert.match(header, /scope="projects"/);
  });

  it("SPEC-12 lets the project tool run when sign-in is not configured", async () => {
    const decision = await decideMcpAccess({
      authorizationHeader: undefined,
      body: { method: "tools/call", params: { name: "project_total" } },
      signInConfigured: false,
      verify: async () => null,
    });
    assert.equal(decision.ok, true);
  });

  it("SPEC-15 allows find and get without a token", async () => {
    for (const name of ["find_furniture", "get_furniture"]) {
      const decision = await decideMcpAccess({
        authorizationHeader: undefined,
        body: { method: "tools/call", params: { name } },
        signInConfigured: true,
        verify: async () => null,
      });
      assert.equal(decision.ok, true);
    }
  });

  it("SPEC-11 rejects a bearer token that does not verify", async () => {
    const decision = await decideMcpAccess({
      authorizationHeader: "Bearer not-a-jwt",
      body: { method: "tools/call", params: { name: "find_furniture" } },
      signInConfigured: true,
      verify: async () => null,
    });
    assert.equal(decision.ok, false);
    if (!decision.ok) assert.equal(decision.error, "invalid_token");
  });

  it("SPEC-19 checks PKCE S256", () => {
    const verifier = "a".repeat(50);
    const challenge = createHash("sha256").update(verifier).digest("base64url");
    assert.equal(verifyPkce(verifier, challenge), true);
    assert.equal(verifyPkce(`${verifier}b`, challenge), false);
    assert.equal(verifyPkce("short", challenge), false);
  });
});
