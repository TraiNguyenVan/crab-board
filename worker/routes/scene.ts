import { Hono, type Context, type Handler } from "hono";
import type { AppEnv } from "../access";
import { withAccess } from "../access";
import { json } from "../http";

export const sceneRoutes = new Hono<AppEnv>();

export async function forwardToRoom(c: Context<AppEnv>): Promise<Response> {
  const acc = c.get("acc");
  if (acc.level === "deny") return json({ error: "denied" }, 401);
  const url = new URL(c.req.url);
  if (url.pathname === "/api/save" && acc.level === "view") return json({ error: "read-only" }, 403);

  const board = acc.board || "board";
  const id = c.env.ROOM.idFromName(board);
  const stub = c.env.ROOM.get(id);
  const fwd = new Request(url.toString(), c.req.raw);
  fwd.headers.set("x-board-level", acc.level);
  fwd.headers.set("x-board-name", encodeURIComponent(board));
  if (acc.user) {
    fwd.headers.set("x-user-email", acc.user.email);
    fwd.headers.set("x-user-name", encodeURIComponent(String(acc.user.name || "")));
    fwd.headers.set("x-user-picture", encodeURIComponent(String(acc.user.picture || "")));
    fwd.headers.set("x-user-guest", "0");
  } else {
    fwd.headers.delete("x-user-email");
    fwd.headers.delete("x-user-name");
    fwd.headers.delete("x-user-picture");
    fwd.headers.set("x-user-guest", "1");
  }
  return stub.fetch(fwd);
}

export const forwardHandler: Handler<AppEnv> = (c) => forwardToRoom(c);

sceneRoutes.all("/scene", withAccess, forwardHandler);
sceneRoutes.all("/save", withAccess, forwardHandler);
sceneRoutes.all("/ws", withAccess, forwardHandler);
