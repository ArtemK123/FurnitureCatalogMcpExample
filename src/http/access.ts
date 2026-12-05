import type { AuthInfo } from "@modelcontextprotocol/sdk/server/auth/types.js";

export const PROJECT_TOOLS = new Set(["project_add", "project_remove", "project_list", "project_total"]);

export type AccessDecision =
  | { ok: true; auth?: AuthInfo }
  | { ok: false; error: string; description: string };

export function wwwAuthenticate(publicBaseUrl: string): string {
  return `Bearer realm="furniture-catalog", scope="projects", resource_metadata="${publicBaseUrl}/.well-known/oauth-protected-resource"`;
}

export async function decideMcpAccess(input: {
  authorizationHeader: string | undefined;
  body: unknown;
  signInConfigured: boolean;
  verify: (token: string) => Promise<AuthInfo | null>;
}): Promise<AccessDecision> {
  const bearer = readBearer(input.authorizationHeader);
  if (bearer.kind === "bad") {
    return { ok: false, error: "invalid_request", description: "Authorization must be a Bearer token." };
  }
  if (bearer.kind === "token") {
    const auth = await input.verify(bearer.token);
    if (!auth) return { ok: false, error: "invalid_token", description: "The bearer token is not valid." };
    return { ok: true, auth };
  }
  const names = toolNames(input.body);
  const needsUser = names.some((name) => PROJECT_TOOLS.has(name));
  if (needsUser && input.signInConfigured) {
    return {
      ok: false,
      error: "sign_in_required",
      description: "Sign in to use the project list. Send the bearer token this server issued.",
    };
  }
  return { ok: true };
}

function toolNames(body: unknown): string[] {
  const messages = Array.isArray(body) ? body : [body];
  return messages.flatMap((message) => {
    const name = toolName(message);
    return name ? [name] : [];
  });
}

function toolName(body: unknown): string | null {
  if (!body || typeof body !== "object") return null;
  const message = body as { method?: unknown; params?: { name?: unknown } };
  if (message.method !== "tools/call") return null;
  return typeof message.params?.name === "string" ? message.params.name : null;
}

function readBearer(
  header: string | undefined,
): { kind: "absent" } | { kind: "bad" } | { kind: "token"; token: string } {
  if (!header?.trim()) return { kind: "absent" };
  const match = /^Bearer\s+(\S+)\s*$/i.exec(header.trim());
  if (!match) return { kind: "bad" };
  return { kind: "token", token: match[1] };
}
