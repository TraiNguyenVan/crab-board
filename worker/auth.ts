/**
 * Google sign-in verification and session cookies.
 *
 * The browser obtains a Google ID token (Google Identity Services), posts it to
 * /api/auth/google, and this module verifies it against Google's JWKS before the
 * Worker mints its own HMAC-signed session cookie. No Google secret is stored:
 * the ID token is the whole proof, and the audience check pins it to our client.
 */

import { cookieRaw } from "./http";
import type { SessionPayload } from "./types";

const enc = new TextEncoder();

export const b64u = (buf: ArrayBuffer | Uint8Array): string =>
  btoa(String.fromCharCode(...new Uint8Array(buf)))
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");

export function b64uDecode(str: string): Uint8Array {
  const s = String(str).replace(/-/g, "+").replace(/_/g, "/");
  const pad = s.length % 4 ? "=".repeat(4 - (s.length % 4)) : "";
  const raw = atob(s + pad);
  const out = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i++) out[i] = raw.charCodeAt(i);
  return out;
}

async function hmacKey(secret: string): Promise<CryptoKey> {
  return crypto.subtle.importKey(
    "raw",
    enc.encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign", "verify"],
  );
}

/** Cookie value = base64url(json).base64url(hmac) */
export async function signSession(env: Env, payload: unknown): Promise<string> {
  if (!env.SESSION_SECRET) throw new Error("SESSION_SECRET missing");
  const body = b64u(enc.encode(JSON.stringify(payload)));
  const sig = await crypto.subtle.sign("HMAC", await hmacKey(env.SESSION_SECRET), enc.encode(body));
  return body + "." + b64u(sig);
}

export async function readSession(req: Request, env: Env): Promise<SessionPayload | null> {
  if (!env.SESSION_SECRET) return null;
  const val = cookieRaw(req, "crab_session");
  if (!val || !val.includes(".")) return null;
  const [body, sig] = val.split(".");
  let ok = false;
  try {
    ok = await crypto.subtle.verify("HMAC", await hmacKey(env.SESSION_SECRET), b64uDecode(sig), enc.encode(body));
  } catch {
    return null;
  }
  if (!ok) return null;
  let payload: unknown;
  try {
    payload = JSON.parse(new TextDecoder().decode(b64uDecode(body)));
  } catch {
    return null;
  }
  if (!payload || typeof payload !== "object") return null;
  const p = payload as Record<string, unknown>;
  if (!p.sub || !p.email) return null;
  if (p.exp && (p.exp as number) < Math.floor(Date.now() / 1000)) return null;
  return p as SessionPayload;
}

export function sessionCookie(value: string, maxAge = 60 * 60 * 24 * 30): string {
  return `crab_session=${value}; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=${maxAge}`;
}

export function clearSessionCookie(): string {
  return "crab_session=; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=0";
}

// ---------------------------------------------------------------- Google JWKS

interface JwksKey extends JsonWebKey {
  kid?: string;
}

let jwksCache: { at: number; keys: JwksKey[] | null } = { at: 0, keys: null };

async function googleKeys(): Promise<JwksKey[]> {
  if (jwksCache.keys && Date.now() - jwksCache.at < 3600_000) return jwksCache.keys;
  const res = await fetch("https://www.googleapis.com/oauth2/v3/certs", {
    headers: { "user-agent": "crab-board-worker" },
    cf: { cacheTtl: 3600 },
  });
  if (!res.ok) throw new Error("jwks fetch failed " + res.status);
  const data = (await res.json()) as { keys?: JwksKey[] };
  const keys = data.keys || [];
  jwksCache = { at: Date.now(), keys };
  return keys;
}

async function keyFor(kid: string | undefined): Promise<CryptoKey> {
  let keys = await googleKeys();
  let match = keys.find((k) => k.kid === kid);
  if (!match) {
    if (jwksCache.keys && Date.now() - jwksCache.at < 600_000) throw new Error("unknown kid " + kid);
    jwksCache.at = 0;
    keys = await googleKeys();
    match = keys.find((k) => k.kid === kid);
  }
  if (!match) throw new Error("unknown kid " + kid);
  return crypto.subtle.importKey(
    "jwk",
    { kty: match.kty, n: match.n, e: match.e, alg: "RS256", ext: true },
    { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" },
    false,
    ["verify"],
  );
}

export interface GoogleClaims {
  sub?: string;
  email?: unknown;
  name?: unknown;
  picture?: unknown;
  aud?: unknown;
  iss?: unknown;
  exp?: unknown;
  iat?: unknown;
  email_verified?: unknown;
  [key: string]: unknown;
}

/** Verify a Google ID token; returns the claims or throws. */
export async function verifyGoogleIdToken(token: unknown, clientId: string): Promise<GoogleClaims> {
  if (!token || typeof token !== "string") throw new Error("missing token");
  const parts = token.split(".");
  if (parts.length !== 3) throw new Error("malformed token");
  const [h, p, s] = parts;

  const header = JSON.parse(new TextDecoder().decode(b64uDecode(h))) as { alg?: unknown; kid?: string };
  if (header.alg !== "RS256") throw new Error("unexpected alg");
  const claims = JSON.parse(new TextDecoder().decode(b64uDecode(p))) as GoogleClaims;

  if (!clientId) throw new Error("GOOGLE_CLIENT_ID not configured");
  const aud = Array.isArray(claims.aud) ? claims.aud : [claims.aud];
  if (!aud.includes(clientId)) throw new Error("audience mismatch");
  if (!["accounts.google.com", "https://accounts.google.com"].includes(claims.iss as string)) {
    throw new Error("bad issuer");
  }
  const now = Math.floor(Date.now() / 1000);
  if (typeof claims.exp !== "number" || claims.exp < now - 60) throw new Error("expired");
  if (claims.iat && (claims.iat as number) > now + 300) throw new Error("issued in the future");
  if (!claims.email) throw new Error("no email claim");
  if (claims.email_verified === false) throw new Error("email not verified");

  const key = await keyFor(header.kid);
  const ok = await crypto.subtle.verify(
    { name: "RSASSA-PKCS1-v1_5" },
    key,
    b64uDecode(s),
    enc.encode(h + "." + p),
  );
  if (!ok) throw new Error("bad signature");
  return claims;
}
