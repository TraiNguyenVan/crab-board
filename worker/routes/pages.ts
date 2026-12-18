import type { Context, Handler } from "hono";
import type { BoardSummary, HomeConfig } from "../../shared/api";
import type { AccessLevel, AppEnv } from "../access";
import { boardOf, keyLevelOf } from "../access";
import { readSession } from "../auth";
import { html } from "../http";
import { noAccessPage } from "../pages/noaccess";
import { landingPage } from "../pages/signin";
import { homeShell, spaShell } from "../pages/spa-shell";
import { getBoard, regCall, rememberUser } from "../registry-client";
import type { BoardRecord, BootConfig, Level, Role, SessionPayload } from "../types";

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

/** The signed-in boards page: the SPA shell with the user's boards injected as `window.__HOME`. */
async function homeResponse(
  c: Context<AppEnv>,
  user: SessionPayload,
  error: string | null,
  status = 200,
): Promise<Response> {
  const { boards, owned, cap } = await regCall<{ boards?: BoardSummary[]; owned?: number; cap?: number }>(
    c.env,
    "/boards?email=" + encodeURIComponent(String(user.email).toLowerCase()),
  );
  const home: HomeConfig = {
    user: { email: user.email, name: String(user.name || ""), picture: String(user.picture || "") },
    boards: boards || [],
    owned: owned ?? 0,
    cap: cap ?? 0,
    error: error || null,
  };
  return homeShell(c.env.ASSETS, home, new URL(c.req.url), status);
}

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
      return homeResponse(c, user, url.searchParams.get("error"));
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
        return homeResponse(c, user, created.error, 429);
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

  const response = await spaShell(env.ASSETS, cfg, url);
  if (key) response.headers.append("set-cookie", `board_key=${key}; Path=/; SameSite=Lax; HttpOnly; Secure`);
  return response;
};
