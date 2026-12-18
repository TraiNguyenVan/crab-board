import type { Handler } from "hono";
import type { BoardSummary } from "../../shared/api";
import type { AccessLevel, AppEnv } from "../access";
import { boardOf, keyLevelOf } from "../access";
import { readSession } from "../auth";
import { html } from "../http";
import { noAccessPage } from "../pages/noaccess";
import { landingPage } from "../pages/signin";
import { boardPage } from "../pages/shell";
import { getBoard, regCall, rememberUser } from "../registry-client";
import type { BoardRecord, BootConfig, Level, Role } from "../types";

export const joinRoute: Handler<AppEnv> = async (c) => {
  const url = new URL(c.req.url);
  const token = url.pathname.slice(3).replace(/[^a-zA-Z0-9]/g, "");
  const user = await readSession(c.req.raw, c.env);
  if (!user) {
    return html(landingPage({ user: null, clientId: c.env.GOOGLE_CLIENT_ID, next: "/j/" + token }));
  }
  const out = await regCall<{ board?: { name: string }; error?: string }>(c.env, "/join", {
    method: "POST",
    body: JSON.stringify({ token, email: String(user.email).toLowerCase() }),
  });
  if (out && out.board) {
    return new Response(null, {
      status: 302,
      headers: { location: "/?board=" + encodeURIComponent(out.board.name) },
    });
  }
  return html(noAccessPage({ user, board: "that invite", clientId: c.env.GOOGLE_CLIENT_ID }), 404);
};

export const rootRoute: Handler<AppEnv> = async (c) => {
  const url = new URL(c.req.url);
  const env = c.env;
  const keyLevel = keyLevelOf(url, c.req.raw, env);
  const board = boardOf(url) || (keyLevel !== "deny" ? "board" : "");
  const user = await readSession(c.req.raw, env);

  // no board named and nothing else to do: the landing page is the answer
  if (!board) {
    if (!user && keyLevel === "deny" && !url.searchParams.get("board")) {
      return html(landingPage({ user: null, clientId: env.GOOGLE_CLIENT_ID, next: "/" }));
    }
    if (user) {
      await rememberUser(env, user);
      const { boards, owned, cap } = await regCall<{
        boards: BoardSummary[];
        owned: number;
        cap: number;
      }>(env, "/boards?email=" + encodeURIComponent(String(user.email).toLowerCase()));
      return html(
        landingPage({
          user,
          boards,
          owned,
          cap,
          clientId: env.GOOGLE_CLIENT_ID,
          error: url.searchParams.get("error"),
        }),
      );
    }
  }

  if (keyLevel === "deny" && !user) {
    return html(
      landingPage({
        user: null,
        clientId: env.GOOGLE_CLIENT_ID,
        next: "/?board=" + encodeURIComponent(board),
        error: "Sign in with the Google account that was invited to this board.",
      }),
      401,
    );
  }

  let meta: BoardRecord | null = await getBoard(env, board);
  let role: Role | null = null;

  if (user) {
    await rememberUser(env, user);
    const email = String(user.email).toLowerCase();
    if (meta) {
      if (meta.owner === email) role = "owner";
      else if (meta.members && meta.members[email]) role = meta.members[email] as Role;
    } else if (keyLevel === "deny") {
      // first signed-in visitor of a fresh board name owns it
      const created = await regCall<{ board?: BoardRecord; error?: string }>(env, "/board", {
        method: "POST",
        body: JSON.stringify({ name: board, title: board, owner: email }),
      });
      if (created && created.board) {
        meta = created.board;
        role = created.board.owner === email ? "owner" : null;
      } else if (created && created.error) {
        return html(
          landingPage({ user, boards: [], clientId: env.GOOGLE_CLIENT_ID, error: created.error }),
          429,
        );
      }
    }
  }

  if (!role && keyLevel === "deny") {
    return html(noAccessPage({ user, board, clientId: env.GOOGLE_CLIENT_ID }), 403);
  }

  let level: AccessLevel = "deny";
  if (role === "owner" || role === "editor") level = "edit";
  else if (role === "viewer") level = "view";
  if (keyLevel === "edit") level = "edit";
  else if (keyLevel === "view" && level === "deny") level = "view";

  const key = url.searchParams.get("k") || "";
  const cfg: BootConfig = {
    board,
    view: level === "view",
    key,
    level: level as Level,
    role: role || (keyLevel === "edit" ? "editor" : keyLevel === "view" ? "viewer" : null),
    canShare: role === "owner" || role === "editor",
    canManage: role === "owner",
    user: user ? { email: user.email, name: user.name as string, picture: user.picture as string } : null,
  };

  const headers: Record<string, string> = {};
  if (key) headers["set-cookie"] = `board_key=${key}; Path=/; SameSite=Lax; HttpOnly; Secure`;

  let version = "1";
  try {
    const h = await env.ASSETS.fetch(new Request(new URL("/app.js", url), { method: "HEAD" }));
    version = (h.headers.get("etag") || String(Date.now())).replace(/"/g, "");
  } catch {
    // assets unavailable (for example in unit tests): keep a stable fallback version
  }

  return html(boardPage({ cfg, version }), 200, headers);
};
