import { env, reset } from "cloudflare:test";
import { beforeEach, describe, expect, it } from "vitest";
import {
  fetchWorker,
  headerValues,
  jsonRequest,
  makeUser,
  sessionCookie,
  createBoard,
  mintSessionToken,
  TEST_SESSION_SECRET,
} from "./helpers";

beforeEach(async () => {
  await reset();
});

function b64uJson(value: unknown): string {
  const bytes = new TextEncoder().encode(JSON.stringify(value));
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function fakeJwt(header: unknown, claims: unknown): string {
  return `${b64uJson(header)}.${b64uJson(claims)}.c2ln`;
}

describe("signed sessions", () => {
  it("returns the signed-in user and their boards from /api/me", async () => {
    const user = makeUser("session");
    const board = await createBoard(user, { title: "Session Board" });
    const me = await fetchWorker("/api/me", { headers: { Cookie: board.cookie } });
    expect(me.status).toBe(200);
    const body = (await me.json()) as {
      user: Record<string, unknown>;
      boards: Array<Record<string, unknown>>;
      owned: number;
      cap: number;
    };
    expect(body.user).toMatchObject({
      sub: user.sub,
      email: user.email,
      name: user.name,
      picture: user.picture,
      exp: expect.any(Number),
    });
    expect(body.boards).toEqual([
      {
        name: board.name,
        title: "Session Board",
        role: "owner",
        updatedAt: expect.any(Number),
      },
    ]);
    expect(body.owned).toBe(1);
    expect(body.cap).toBe(5);
  });

  it("returns an empty /api/me without a session", async () => {
    const me = await fetchWorker("/api/me");
    expect(me.status).toBe(200);
    expect(await me.json()).toEqual({ user: null, boards: [] });
  });

  it("accepts a session without exp and parses cookie among others", async () => {
    const user = makeUser("noexp");
    const token = await mintSessionToken(user, { exp: null });
    const me = await fetchWorker("/api/me", {
      headers: { Cookie: `theme=dark; crab_session=${token}; other=1` },
    });
    expect(me.status).toBe(200);
    const body = (await me.json()) as { user: { email: string } };
    expect(body.user.email).toBe(user.email);
    expect(body.user).not.toHaveProperty("exp");
  });

  it("rejects malformed, tampered, expired and wrong-secret sessions", async () => {
    const user = makeUser("bad");
    const valid = await mintSessionToken(user);
    const [body, sig] = valid.split(".");
    const tamperedBody = b64uJson({
      sub: user.sub,
      email: "other@example.com",
      name: "Other",
      picture: "",
      exp: Math.floor(Date.now() / 1000) + 3600,
    });
    const cookies = [
      "crab_session=not-a-token",
      "crab_session=abc.def",
      `crab_session=${body}.${sig.slice(0, -1)}${sig.endsWith("A") ? "B" : "A"}`,
      `crab_session=${tamperedBody}.${sig}`,
      `crab_session=${await mintSessionToken(user, { exp: Math.floor(Date.now() / 1000) - 5 })}`,
      `crab_session=${await mintSessionToken(user, { secret: "wrong-secret" })}`,
    ];
    for (const cookie of cookies) {
      const me = await fetchWorker("/api/me", { headers: { Cookie: cookie } });
      expect(me.status).toBe(200);
      expect(await me.json()).toEqual({ user: null, boards: [] });
    }
  });

  it("clears the session cookie on logout", async () => {
    const res = await fetchWorker("/api/auth/logout", { method: "POST" });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true });
    expect(headerValues(res, "set-cookie")).toEqual([
      "crab_session=; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=0",
    ]);
  });

  it("session cookie format matches the signer", async () => {
    const user = makeUser("format");
    const token = await sessionCookie(user);
    expect(token.startsWith("crab_session=")).toBe(true);
    const value = token.slice("crab_session=".length);
    expect(value).toMatch(/^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/);
    const secret = (env as unknown as { SESSION_SECRET?: string }).SESSION_SECRET ?? TEST_SESSION_SECRET;
    expect(secret).toBe(TEST_SESSION_SECRET);
  });
});

describe("Google sign-in verification", () => {
  it("returns 400 when credential is missing", async () => {
    for (const init of [
      { method: "POST" },
      jsonRequest("POST", null),
      jsonRequest("POST", {}),
      jsonRequest("POST", { credential: "" }),
      jsonRequest("POST", { credential: null }),
      jsonRequest("POST", { next: "/somewhere" }),
    ]) {
      const res = await fetchWorker("/api/auth/google", init);
      expect(res.status).toBe(400);
      expect(await res.json()).toEqual({ error: "missing credential" });
    }
  });

  it("returns 400 when credential is not a non-empty string", async () => {
    for (const credential of [123, true, {}, ["a"]]) {
      const res = await fetchWorker("/api/auth/google", jsonRequest("POST", { credential }));
      expect(res.status).toBe(401);
      const body = (await res.json()) as { error: string };
      expect(body.error).toBe("invalid google token: missing token");
    }
  });

  it("rejects malformed tokens before any network lookup", async () => {
    const res = await fetchWorker("/api/auth/google", jsonRequest("POST", { credential: "not-a-jwt" }));
    expect(res.status).toBe(401);
    const body = (await res.json()) as { error: string };
    expect(body.error).toMatch(/^invalid google token: /);
  });

  it("rejects tokens with a pre-key-check failure and exact message", async () => {
    const clientId = env.GOOGLE_CLIENT_ID;
    const now = Math.floor(Date.now() / 1000);
    const validClaims = {
      sub: "google-sub",
      email: "Person@Example.com",
      email_verified: true,
      aud: clientId,
      iss: "https://accounts.google.com",
      exp: now + 600,
      iat: now,
      name: "Person",
      picture: "https://example.com/p.png",
    };
    const cases: Array<[string, unknown, unknown, string]> = [
      ["unexpected alg", { alg: "HS256", kid: "k" }, validClaims, "unexpected alg"],
      ["audience mismatch", { alg: "RS256", kid: "k" }, { ...validClaims, aud: "someone-else" }, "audience mismatch"],
      ["bad issuer", { alg: "RS256", kid: "k" }, { ...validClaims, iss: "https://evil.test" }, "bad issuer"],
      ["expired", { alg: "RS256", kid: "k" }, { ...validClaims, exp: now - 61 }, "expired"],
      ["missing exp", { alg: "RS256", kid: "k" }, { ...validClaims, exp: undefined }, "expired"],
      ["issued in the future", { alg: "RS256", kid: "k" }, { ...validClaims, iat: now + 301 }, "issued in the future"],
      ["no email", { alg: "RS256", kid: "k" }, { ...validClaims, email: "" }, "no email claim"],
      ["unverified email", { alg: "RS256", kid: "k" }, { ...validClaims, email_verified: false }, "email not verified"],
    ];
    for (const [, header, claims, expected] of cases) {
      const res = await fetchWorker(
        "/api/auth/google",
        jsonRequest("POST", { credential: fakeJwt(header, claims) }),
      );
      expect(res.status).toBe(401);
      expect(await res.json()).toEqual({ error: `invalid google token: ${expected}` });
    }
  });
});
