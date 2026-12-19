import type { MiddlewareHandler } from "hono";
import { readSession } from "./auth";
import { cookieRaw } from "./http";
import { getBoard } from "./registry-client";
import type { BoardRecord, Level, Role, SessionPayload } from "./types";

export const NAME_RE = /^[a-z0-9][a-z0-9_-]{0,31}$/;

export type KeyLevel = "edit" | "view" | "deny";
export type AccessLevel = Level | "deny";

export interface Access {
  board: string;
  keyLevel: KeyLevel;
  user: SessionPayload | null;
  meta: BoardRecord | null;
  role: Role | null;
  level: AccessLevel;
}

export type AppEnv = {
  Bindings: Env;
  Variables: { acc: Access };
};

export const boardOf = (url: URL): string => {
  const b = (url.searchParams.get("board") || "").toLowerCase();
  return NAME_RE.test(b) ? b : "";
};

export function keyLevelOf(url: URL, req: Request, env: Env): KeyLevel {
  if (!env.BOARD_KEY && !env.VIEW_KEY) return "deny";
  const k = url.searchParams.get("k") || cookieRaw(req, "board_key");
  if (!k) return "deny";
  if (env.BOARD_KEY && k === env.BOARD_KEY) return "edit";
  if (env.VIEW_KEY && k === env.VIEW_KEY) return "view";
  return "deny";
}

/** Everything that decides who may do what on one board. */
export async function accessFor(env: Env, req: Request, url: URL): Promise<Access> {
  const board = boardOf(url);
  const keyLevel = keyLevelOf(url, req, env);
  const user = await readSession(req, env);
  const meta = board ? await getBoard(env, board) : null;

  let role: Role | null = null;
  if (user && meta) {
    const email = String(user.email).toLowerCase();
    if (meta.owner === email) role = "owner";
    else if (meta.members && meta.members[email]) role = meta.members[email] as Role;
  }

  let level: AccessLevel = "deny";
  if (role === "owner" || role === "editor") level = "edit";
  else if (role === "viewer") level = "view";
  if (keyLevel === "edit") level = "edit";
  else if (keyLevel === "view" && level === "deny") level = "view";

  return { board, keyLevel, user, meta, role, level };
}

export const withAccess: MiddlewareHandler<AppEnv> = async (c, next) => {
  const url = new URL(c.req.url);
  c.set("acc", await accessFor(c.env, c.req.raw, url));
  await next();
};
