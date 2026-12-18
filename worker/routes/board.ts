import { Hono } from "hono";
import type { AppEnv } from "../access";
import { withAccess } from "../access";
import { json } from "../http";
import { regCall } from "../registry-client";
import type { BoardRecord, InviteRecord } from "../types";
import {
  deleteBoardSchema,
  emailQuerySchema,
  inviteBodySchema,
  memberAddSchema,
  renameBoardSchema,
  validate,
} from "../validation";

export const boardRoutes = new Hono<AppEnv>();

boardRoutes.all("/meta", withAccess, async (c) => {
  const acc = c.get("acc");
  if (!acc.board) return json({ error: "missing board" }, 400);
  if (acc.level === "deny") return json({ error: "no access" }, 403);
  const members = Object.entries((acc.meta && acc.meta.members) || {}).map(([email, role]) => ({
    email,
    role,
  }));
  let profiles: Record<string, { name?: string; picture?: string }> = {};
  if (members.length) {
    const out = await regCall<{ users?: Record<string, { name?: string; picture?: string }> }>(
      c.env,
      "/users?emails=" + encodeURIComponent(members.map((m) => m.email).join(",")),
    );
    profiles = out.users || {};
  }
  return json({
    board: acc.board,
    title: (acc.meta && acc.meta.title) || acc.board,
    owner: acc.meta ? acc.meta.owner : null,
    role: acc.role,
    level: acc.level,
    canShare: acc.role === "owner" || acc.role === "editor",
    canManage: acc.role === "owner",
    signedIn: !!acc.user,
    members: members.map((m) => ({
      ...m,
      name: (profiles[m.email] || {}).name || m.email,
      picture: (profiles[m.email] || {}).picture || "",
    })),
  });
});

boardRoutes.post("/member", withAccess, async (c) => {
  const acc = c.get("acc");
  if (!acc.user) return json({ error: "sign in first" }, 401);
  if (acc.role !== "owner") return json({ error: "only the owner can change access" }, 403);
  const body = await c.req.raw.json().catch(() => null);
  const parsed = validate(memberAddSchema, body);
  if (!parsed.ok) return json({ error: parsed.error }, 400);
  const email = parsed.data.email;
  const out = await regCall<{ board?: BoardRecord; error?: string }>(c.env, "/member", {
    method: "POST",
    body: JSON.stringify({
      board: acc.board,
      email,
      role: parsed.data.role || "viewer",
      actor: acc.user.email.toLowerCase(),
    }),
  });
  if (out.error) return json({ error: out.error }, out.error.includes("limit") ? 429 : 400);
  return json({
    ok: true,
    members: Object.entries(out.board!.members).map(([e, r]) => ({ email: e, role: r })),
  });
});

boardRoutes.delete("/member", withAccess, async (c) => {
  const acc = c.get("acc");
  if (!acc.user) return json({ error: "sign in first" }, 401);
  const url = new URL(c.req.url);
  const parsedEmail = validate(emailQuerySchema, url.searchParams.get("email") || "");
  const email = parsedEmail.ok ? parsedEmail.data : "";
  const out = await regCall<{ board?: BoardRecord; error?: string }>(
    c.env,
    "/member?board=" +
      encodeURIComponent(acc.board) +
      "&email=" +
      encodeURIComponent(email) +
      "&actor=" +
      encodeURIComponent(acc.user.email.toLowerCase()),
    { method: "DELETE" },
  );
  if (out.error) return json({ error: out.error }, 403);
  return json({
    ok: true,
    members: Object.entries(out.board!.members).map(([e, r]) => ({ email: e, role: r })),
  });
});

boardRoutes.post("/invite", withAccess, async (c) => {
  const acc = c.get("acc");
  if (!acc.user) return json({ error: "sign in first" }, 401);
  if (acc.level !== "edit") return json({ error: "no access" }, 403);
  const body = await c.req.raw.json().catch(() => null);
  const parsed = validate(inviteBodySchema, body);
  const role = parsed.ok ? parsed.data.role || "viewer" : "viewer";
  const out = await regCall<{ invite?: InviteRecord; error?: string }>(c.env, "/invite", {
    method: "POST",
    body: JSON.stringify({
      board: acc.board,
      role,
      actor: acc.user.email.toLowerCase(),
    }),
  });
  if (out.error) return json({ error: out.error }, 403);
  const url = new URL(c.req.url);
  return json({
    url: url.origin + "/j/" + out.invite!.token,
    role: out.invite!.role,
    expiresAt: out.invite!.expiresAt,
  });
});

boardRoutes.post("/rename", withAccess, async (c) => {
  const acc = c.get("acc");
  if (!acc.user || acc.role !== "owner") return json({ error: "only the owner can rename" }, 403);
  const body = await c.req.raw.json().catch(() => null);
  const parsed = validate(renameBoardSchema, body);
  if (!parsed.ok) return json({ error: parsed.error }, 400);
  const out = await regCall<{ board?: BoardRecord; error?: string }>(c.env, "/rename", {
    method: "POST",
    body: JSON.stringify({
      board: acc.board,
      title: parsed.data,
      actor: acc.user.email.toLowerCase(),
    }),
  });
  if (out.error) return json({ error: out.error }, out.error.includes("empty") ? 400 : 403);
  return json({ ok: true, title: out.board!.title });
});

boardRoutes.post("/delete", withAccess, async (c) => {
  const acc = c.get("acc");
  // only a signed-in owner: a ?k= key link never grants delete
  if (!acc.user || acc.role !== "owner") return json({ error: "only the owner can delete a board" }, 403);
  const body = await c.req.raw.json().catch(() => null);
  const parsed = validate(deleteBoardSchema(acc.board), body);
  if (!parsed.ok) return json({ error: parsed.error }, 400);
  // wipe the scene first: if this fails the board stays registered and can be retried
  const wipe = await c.env.ROOM.get(c.env.ROOM.idFromName(acc.board)).fetch(
    new Request("https://room/internal/wipe", { method: "POST" }),
  );
  if (!wipe.ok) return json({ error: "could not clear the board, try again" }, 500);
  const out = await regCall<{ error?: string }>(c.env, "/delete", {
    method: "POST",
    body: JSON.stringify({ board: acc.board, actor: acc.user.email.toLowerCase() }),
  });
  if (out.error) return json({ error: out.error }, 403);
  return json({ ok: true });
});
