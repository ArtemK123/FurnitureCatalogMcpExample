import { randomBytes } from "node:crypto";
import { SignJWT, jwtVerify } from "jose";

export type AccessClaims = {
  userId: string;
  login: string | null;
  clientId: string;
  scope: string;
  expiresAt?: number;
};

export async function signAccessToken(input: {
  secret: Uint8Array;
  issuer: string;
  audience: string;
  subject: string;
  clientId: string;
  login: string;
  ttlSeconds: number;
}): Promise<string> {
  return new SignJWT({ client_id: input.clientId, scope: "projects", login: input.login })
    .setProtectedHeader({ alg: "HS256" })
    .setIssuer(input.issuer)
    .setAudience(input.audience)
    .setSubject(input.subject)
    .setIssuedAt()
    .setExpirationTime(`${input.ttlSeconds}s`)
    .setJti(randomBytes(16).toString("base64url"))
    .sign(input.secret);
}

export async function readAccessToken(input: {
  token: string;
  secret: Uint8Array;
  issuer: string;
  audience: string;
}): Promise<AccessClaims | null> {
  try {
    const { payload } = await jwtVerify(input.token, input.secret, {
      issuer: input.issuer,
      audience: input.audience,
      algorithms: ["HS256"],
      clockTolerance: 5,
    });
    if (typeof payload.sub !== "string" || !payload.sub) return null;
    if (typeof payload.client_id !== "string" || !payload.client_id) return null;
    const login = typeof payload.login === "string" && payload.login ? payload.login : null;
    return {
      userId: payload.sub,
      login,
      clientId: payload.client_id,
      scope: typeof payload.scope === "string" ? payload.scope : "",
      ...(typeof payload.exp === "number" ? { expiresAt: payload.exp } : {}),
    };
  } catch {
    return null;
  }
}
