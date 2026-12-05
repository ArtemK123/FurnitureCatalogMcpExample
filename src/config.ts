import { randomBytes } from "node:crypto";
import path from "node:path";

const GITHUB_AUTHORIZE_URL = "https://github.com/login/oauth/authorize";
const GITHUB_TOKEN_URL = "https://github.com/login/oauth/access_token";
const GITHUB_USER_URL = "https://api.github.com/user";
const DEFAULT_CATALOG_URL = "https://furniture.mock.shop/api";

export type AppConfig = {
  port: number;
  host: string;
  publicBaseUrl: string;
  catalogUrl: string;
  githubClientId: string | null;
  githubClientSecret: string | null;
  signInConfigured: boolean;
  githubAuthorizeUrl: string;
  githubTokenUrl: string;
  githubUserUrl: string;
  jwtSecret: Uint8Array;
  jwtTtlSeconds: number;
  publicClientId: string | null;
  publicClientRedirectUris: string[];
  extraHosts: string[];
  revision: string;
  projectStorePath: string;
};

export function loadConfig(env: NodeJS.ProcessEnv = process.env): AppConfig {
  const port = readPort(env.PORT);
  const githubClientId = blankToNull(env.GITHUB_CLIENT_ID);
  const githubClientSecret = blankToNull(env.GITHUB_CLIENT_SECRET);
  const ttl = readTtl(env.JWT_TTL_SECONDS);

  return {
    port,
    host: blankToNull(env.HOST) ?? "0.0.0.0",
    publicBaseUrl: readBase(env.PUBLIC_BASE_URL, port),
    catalogUrl: blankToNull(env.CATALOG_URL) ?? DEFAULT_CATALOG_URL,
    githubClientId,
    githubClientSecret,
    signInConfigured: Boolean(githubClientId && githubClientSecret),
    githubAuthorizeUrl: blankToNull(env.GITHUB_AUTHORIZE_URL) ?? GITHUB_AUTHORIZE_URL,
    githubTokenUrl: blankToNull(env.GITHUB_TOKEN_URL) ?? GITHUB_TOKEN_URL,
    githubUserUrl: blankToNull(env.GITHUB_USER_URL) ?? GITHUB_USER_URL,
    jwtSecret: jwtKey(env.JWT_SECRET),
    jwtTtlSeconds: ttl,
    publicClientId: blankToNull(env.OAUTH_PUBLIC_CLIENT_ID),
    publicClientRedirectUris: splitList(env.OAUTH_PUBLIC_CLIENT_REDIRECT_URIS),
    extraHosts: splitList(env.ALLOWED_HOSTS),
    revision: blankToNull(env.GIT_SHA) ?? "unknown",
    projectStorePath: blankToNull(env.PROJECT_STORE_PATH) ?? path.join(process.cwd(), "data", "projects.json"),
  };
}

export function mcpResource(publicBaseUrl: string): string {
  return `${publicBaseUrl}/mcp`;
}

function blankToNull(value: string | undefined): string | null {
  const trimmed = value?.trim();
  return trimmed ? trimmed : null;
}

function splitList(value: string | undefined): string[] {
  if (!value?.trim()) return [];
  return value
    .split(",")
    .map((part) => part.trim())
    .filter(Boolean);
}

function readPort(value: string | undefined): number {
  if (!value?.trim()) return 3000;
  const port = Number(value);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error("PORT must be an integer from 1 to 65535.");
  }
  return port;
}

function readTtl(value: string | undefined): number {
  if (!value?.trim()) return 900;
  const seconds = Number(value);
  if (!Number.isInteger(seconds) || seconds < 60 || seconds > 3600) {
    throw new Error("JWT_TTL_SECONDS must be an integer from 60 to 3600.");
  }
  return seconds;
}

function readBase(value: string | undefined, port: number): string {
  const raw = value?.trim() ? value.trim() : `http://127.0.0.1:${port}`;
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new Error("PUBLIC_BASE_URL must be an http or https URL.");
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw new Error("PUBLIC_BASE_URL must be an http or https URL.");
  }
  url.hash = "";
  url.search = "";
  url.pathname = url.pathname.replace(/\/+$/, "");
  return url.toString().replace(/\/+$/, "");
}

function jwtKey(value: string | undefined): Uint8Array {
  const raw = value?.trim();
  if (raw) return new TextEncoder().encode(raw);
  return randomBytes(32);
}
