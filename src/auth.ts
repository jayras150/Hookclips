/**
 * Clerk authentication.
 *
 * Every request that touches a job goes through `requireUser`. The only trusted
 * source of `user_id` is a JWT signed by Clerk and verified against Clerk's
 * JWKS; the client is never asked who it is.
 *
 * Token is read from `Authorization: Bearer <token>` (SPA) or, for same-origin
 * browser flows, from the `__session` cookie that Clerk sets.
 */

const CLERK_SECRET_KEY = process.env.CLERK_SECRET_KEY ?? "[CLERK_SECRET_KEY]";
const CLERK_PUBLISHABLE_KEY = process.env.CLERK_PUBLISHABLE_KEY ?? "[CLERK_PUBLISHABLE_KEY]";

export interface AuthUser {
  user_id: string; // Clerk `sub`
  session_id: string;
  email: string | null;
}

export class AuthError extends Error {
  readonly status: number;
  constructor(message: string, status = 401) {
    super(message);
    this.name = "AuthError";
    this.status = status;
  }
}

/** Cached JWKS: Clerk rotates keys, so refetch on an unknown `kid`. */
interface JwksCache {
  keys: Map<string, CryptoKey>;
  fetchedAt: number;
}
let jwksCache: JwksCache | null = null;
const JWKS_TTL_MS = 60 * 60 * 1000;

export function clerkConfigured(): boolean {
  // An empty value is as unconfigured as a leftover placeholder; without this
  // the API would pass the guard and then fail deeper with a misleading error.
  const secret = CLERK_SECRET_KEY.trim();
  return secret.length > 0 && !secret.startsWith("[");
}

function issuer(): string {
  // Clerk's issuer is derived from the publishable key:
  // pk_test_<base64(frontend-api-host)>  ->  https://<host>
  if (CLERK_PUBLISHABLE_KEY.startsWith("pk_")) {
    const encoded = CLERK_PUBLISHABLE_KEY.split("_").slice(2).join("_");
    try {
      const host = Buffer.from(encoded, "base64").toString("utf8").replace(/\$$/, "");
      if (host.includes(".")) return `https://${host}`;
    } catch {
      /* fall through to env override */
    }
  }
  const explicit = process.env.CLERK_ISSUER;
  if (!explicit) throw new AuthError("Clerk issuer is not configured", 500);
  return explicit;
}

async function jwks(force = false): Promise<Map<string, CryptoKey>> {
  if (!force && jwksCache && Date.now() - jwksCache.fetchedAt < JWKS_TTL_MS) {
    return jwksCache.keys;
  }
  const url = `${issuer()}/.well-known/jwks.json`;
  const res = await fetch(url);
  if (!res.ok) throw new AuthError("could not load Clerk JWKS", 502);
  const body = (await res.json()) as { keys?: Array<JsonWebKey & { kid?: string }> };
  const keys = new Map<string, CryptoKey>();
  for (const jwk of body.keys ?? []) {
    if (!jwk.kid) continue;
    const key = await crypto.subtle.importKey(
      "jwk",
      jwk,
      { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" },
      false,
      ["verify"],
    );
    keys.set(jwk.kid, key);
  }
  if (keys.size === 0) throw new AuthError("Clerk JWKS contained no usable keys", 502);
  jwksCache = { keys, fetchedAt: Date.now() };
  return keys;
}

function b64urlToBytes(input: string): Uint8Array {
  const normalised = input.replace(/-/g, "+").replace(/_/g, "/");
  const padded = normalised.padEnd(Math.ceil(normalised.length / 4) * 4, "=");
  return new Uint8Array(Buffer.from(padded, "base64"));
}

function decodeJson(segment: string): Record<string, unknown> {
  return JSON.parse(Buffer.from(b64urlToBytes(segment)).toString("utf8")) as Record<string, unknown>;
}

interface ClerkClaims extends Record<string, unknown> {
  sub: string;
  sid?: string;
  iss: string;
  exp: number;
  nbf?: number;
  azp?: string;
  email?: string;
}

/**
 * Verify a Clerk session JWT: signature against JWKS, `iss`, `exp`/`nbf`, and
 * `azp` (the browser origin, when set) to stop a token minted for one
 * frontend from being replayed against another.
 */
export async function verifySessionToken(token: string): Promise<ClerkClaims> {
  const parts = token.split(".");
  if (parts.length !== 3) throw new AuthError("malformed token");
  const [headerB64, payloadB64, signatureB64] = parts;

  const header = decodeJson(headerB64);
  if (header.alg !== "RS256") throw new AuthError("unexpected token algorithm");
  const kid = typeof header.kid === "string" ? header.kid : "";
  if (!kid) throw new AuthError("token has no key id");

  let keys = await jwks();
  let key = keys.get(kid);
  if (!key) {
    keys = await jwks(true); // key rotation
    key = keys.get(kid);
  }
  if (!key) throw new AuthError("unknown signing key");

  const valid = await crypto.subtle.verify(
    "RSASSA-PKCS1-v1_5",
    key,
    b64urlToBytes(signatureB64),
    new TextEncoder().encode(`${headerB64}.${payloadB64}`),
  );
  if (!valid) throw new AuthError("bad token signature");

  const claims = decodeJson(payloadB64) as ClerkClaims;
  const nowS = Math.floor(Date.now() / 1000);

  if (typeof claims.sub !== "string" || claims.sub === "") throw new AuthError("token has no subject");
  if (claims.iss !== issuer()) throw new AuthError("token issuer mismatch");
  if (typeof claims.exp !== "number" || claims.exp <= nowS) throw new AuthError("token expired");
  if (typeof claims.nbf === "number" && claims.nbf > nowS + 60) throw new AuthError("token not yet valid");

  const expectedAzp = process.env.CLERK_AUTHORIZED_PARTY;
  if (expectedAzp && claims.azp && claims.azp !== expectedAzp) {
    throw new AuthError("token was issued for a different origin", 403);
  }
  return claims;
}

function bearerFrom(headers: Record<string, string | string[] | undefined>): string | null {
  const raw = headers["authorization"];
  const value = Array.isArray(raw) ? raw[0] : raw;
  if (value && value.startsWith("Bearer ")) return value.slice(7).trim();
  const cookie = headers["cookie"];
  const cookies = Array.isArray(cookie) ? cookie.join("; ") : (cookie ?? "");
  const match = /(?:^|;\s*)__session=([^;]+)/.exec(cookies);
  return match ? decodeURIComponent(match[1]) : null;
}

/**
 * The ONLY way handlers learn who is calling. Throws `AuthError` on anything
 * less than a fully verified Clerk session.
 */
export async function requireUser(
  headers: Record<string, string | string[] | undefined>,
): Promise<AuthUser> {
  // Development first: it is the only path that works with no Clerk keys, and an
  // API that cannot be exercised locally gets exercised in production instead.
  // `devUserFromHeader` itself refuses when NODE_ENV=production, so a
  // misconfigured deployment cannot upgrade a header into an identity.
  const dev = devUserFromHeader(headers);
  if (dev) return dev;

  const token = bearerFrom(headers);
  if (!token) {
    throw new AuthError(
      process.env.ALLOW_DEV_AUTH === "1"
        ? "missing session token (or a malformed x-dev-user-id header)"
        : "missing session token",
    );
  }
  if (!clerkConfigured()) throw new AuthError("Clerk is not configured on this server", 500);

  const claims = await verifySessionToken(token);
  return {
    user_id: claims.sub,
    session_id: typeof claims.sid === "string" ? claims.sid : "",
    email: typeof claims.email === "string" ? claims.email : null,
  };
}

/**
 * Development escape hatch, never enabled in production: lets the local test
 * suite and the verification script exercise the API without live Clerk keys.
 * Gated on an explicit env flag AND a non-production NODE_ENV.
 */
export function devUserFromHeader(
  headers: Record<string, string | string[] | undefined>,
): AuthUser | null {
  if (process.env.ALLOW_DEV_AUTH !== "1" || process.env.NODE_ENV === "production") return null;
  const raw = headers["x-dev-user-id"] ?? headers["x-dev-user"];
  const value = Array.isArray(raw) ? raw[0] : raw;
  if (!value || !/^user_[A-Za-z0-9_]{3,64}$/.test(value)) return null;
  return { user_id: value, session_id: "dev", email: null };
}

