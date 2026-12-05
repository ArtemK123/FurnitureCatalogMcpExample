import type { Request } from "express";

// Caddy is the only proxy that should set this. Direct callers keep the socket address.
export function clientAddress(req: Request, trustCaddyForwardedFor: boolean): string {
  const socket = normalize(req.socket?.remoteAddress);
  if (!trustCaddyForwardedFor) return socket;
  const header = req.header("x-forwarded-for");
  if (!header) return socket;
  const hops = header
    .split(",")
    .map((part) => part.trim())
    .filter(Boolean);
  const last = hops.at(-1);
  return last ? normalize(last) : socket;
}

function normalize(value: string | undefined): string {
  if (!value) return "unknown";
  return value.startsWith("::ffff:") ? value.slice("::ffff:".length) : value;
}
