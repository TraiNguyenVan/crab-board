import { Hono } from "hono";
import type { AppEnv } from "../access";
import { clearSessionCookie, sessionCookie, signSession, verifyGoogleIdToken } from "../auth";
import { errorText, json } from "../http";
import { rememberUser } from "../registry-client";
import { credentialBodySchema, validate } from "../validation";

export const authRoutes = new Hono<AppEnv>();

authRoutes.post("/google", async (c) => {
  const body = await c.req.raw.json().catch(() => null);
  const parsed = validate(credentialBodySchema, body);
  if (!parsed.ok) return json({ error: parsed.error }, 400);
  let claims;
  try {
    claims = await verifyGoogleIdToken(parsed.data.credential, c.env.GOOGLE_CLIENT_ID);
  } catch (err) {
    return json({ error: "invalid google token: " + errorText(err) }, 401);
  }
  const user = {
    sub: claims.sub as string,
    email: String(claims.email).toLowerCase(),
    name: (claims.name || claims.email) as string,
    picture: (claims.picture || "") as string,
  };
  await rememberUser(c.env, user);
  const token = await signSession(c.env, {
    sub: user.sub,
    email: user.email,
    name: user.name,
    picture: user.picture,
    exp: Math.floor(Date.now() / 1000) + 60 * 60 * 24 * 30,
  });
  const next =
    typeof parsed.data.next === "string" && parsed.data.next.startsWith("/") ? parsed.data.next : "/";
  return json({ ok: true, user, next }, 200, { "set-cookie": sessionCookie(token) });
});

authRoutes.post("/logout", async () => {
  return json({ ok: true }, 200, { "set-cookie": clearSessionCookie() });
});
