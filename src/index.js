/**
 * Crab Board: shared Excalidraw boards on Cloudflare Workers.
 *
 *   GET  /                     landing (signed out) or board (signed in / key)
 *   GET  /privacy              privacy policy (needed for the OAuth brand)
 *   GET  /j/:token             accept an invite link
 *   POST /api/auth/google      verify Google ID token, mint session cookie
 *   POST /api/auth/logout
 *   GET  /api/me               session user + their boards
 *   POST /api/boards           create a board (owner)
 *   GET  /api/board/meta       members + roles for one board
 *   POST /api/board/member     add or change a member (owner)
 *   DEL  /api/board/member     remove a member (owner) or leave (self)
 *   POST /api/board/invite     mint an invite link (owner/editor)
 *   POST /api/board/rename     {title} (owner)
 *   POST /api/board/delete     {confirm: <board id>} wipe scene + registry record (owner)
 *   GET  /api/scene            {"rev","elements","files"}
 *   POST /api/save             {"elements","files"} -> {"rev"}   (edit only)
 *   WS   /api/ws               init + live broadcast of every save
 *
 * Access is decided per board: an owner/editor/viewer from the Registry
 * Durable Object, or the legacy keyed link (?k=). The BoardRoom object only
 * ever trusts the level the Worker hands it, and refuses writes to viewer
 * sockets, so a viewer cannot write even with a patched page.
 */

import { readSession, signSession, sessionCookie, clearSessionCookie, verifyGoogleIdToken } from "./auth.js";
import { landingPage, privacyPage, noAccessPage, boardPage } from "./pages.js";

export { BoardRoom } from "./room.js";
export { Registry } from "./registry.js";

const NAME_RE = /^[a-z0-9][a-z0-9_-]{0,31}$/;

const boardOf = (url) => {
  const b = (url.searchParams.get("board") || "").toLowerCase();
  return NAME_RE.test(b) ? b : "";
};

function cookieRaw(req, name) {
  const raw = req.headers.get("cookie") || "";
  for (const part of raw.split(";")) {
    const [k, ...v] = part.trim().split("=");
    if (k === name) return v.join("=");
  }
  return "";
}

function keyLevelOf(url, req, env) {
  if (!env.BOARD_KEY && !env.VIEW_KEY) return "deny";
  const k = url.searchParams.get("k") || cookieRaw(req, "board_key");
  if (!k) return "deny";
  if (env.BOARD_KEY && k === env.BOARD_KEY) return "edit";
  if (env.VIEW_KEY && k === env.VIEW_KEY) return "view";
  return "deny";
}

const json = (obj, status = 200, headers = {}) =>
  new Response(JSON.stringify(obj), {
    status,
    headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store", ...headers },
  });

const html = (body, status = 200, headers = {}) =>
  new Response(body, {
    status,
    headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store", ...headers },
  });

const reg = (env) => env.REGISTRY.get(env.REGISTRY.idFromName("global"));

async function regCall(env, path, init) {
  const res = await reg(env).fetch(new Request("https://registry" + path, init));
  return res.json();
}

async function getBoard(env, name) {
  const { board } = await regCall(env, "/board?name=" + encodeURIComponent(name));
  return board;
}

async function rememberUser(env, user) {
  await regCall(env, "/user", {
    method: "POST",
    body: JSON.stringify({ sub: user.sub, email: user.email, name: user.name, picture: user.picture }),
  });
}

/** Everything that decides who may do what on one board. */
async function accessFor(env, req, url) {
  const board = boardOf(url);
  const keyLevel = keyLevelOf(url, req, env);
  const user = await readSession(req, env);
  const meta = board ? await getBoard(env, board) : null;

  let role = null;
  if (user && meta) {
    const email = String(user.email).toLowerCase();
    if (meta.owner === email) role = "owner";
    else if (meta.members && meta.members[email]) role = meta.members[email];
  }

  let level = "deny";
  if (role === "owner" || role === "editor") level = "edit";
  else if (role === "viewer") level = "view";
  if (keyLevel === "edit") level = "edit";
  else if (keyLevel === "view" && level === "deny") level = "view";

  return { board, keyLevel, user, meta, role, level };
}

export default {
  async fetch(req, env) {
    const url = new URL(req.url);
    const path = url.pathname;

    try {
      if (path === "/privacy") return html(privacyPage());

      if (path.startsWith("/j/")) {
        const token = path.slice(3).replace(/[^a-zA-Z0-9]/g, "");
        const user = await readSession(req, env);
        if (!user) {
          return html(landingPage({ user: null, clientId: env.GOOGLE_CLIENT_ID, next: "/j/" + token }));
        }
        const out = await regCall(env, "/join", {
          method: "POST",
          body: JSON.stringify({ token, email: String(user.email).toLowerCase() }),
        });
        if (out && out.board) {
          return new Response(null, { status: 302, headers: { location: "/?board=" + encodeURIComponent(out.board.name) } });
        }
        return html(noAccessPage({ user, board: "that invite", clientId: env.GOOGLE_CLIENT_ID }), 404);
      }

      if (path === "/" || path === "/index.html") {
        const keyLevel = keyLevelOf(url, req, env);
        const board = boardOf(url) || (keyLevel !== "deny" ? "board" : "");
        const user = await readSession(req, env);

        // no board named and nothing else to do: the landing page is the answer
        if (!board) {
          if (!user && keyLevel === "deny" && !url.searchParams.get("board")) {
            return html(landingPage({ user: null, clientId: env.GOOGLE_CLIENT_ID, next: "/" }));
          }
          if (user) {
            await rememberUser(env, user);
            const { boards, owned, cap } = await regCall(env, "/boards?email=" + encodeURIComponent(user.email.toLowerCase()));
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

        let meta = await getBoard(env, board);
        let role = null;

        if (user) {
          await rememberUser(env, user);
          const email = String(user.email).toLowerCase();
          if (meta) {
            if (meta.owner === email) role = "owner";
            else if (meta.members && meta.members[email]) role = meta.members[email];
          } else if (keyLevel === "deny") {
            // first signed-in visitor of a fresh board name owns it
            const created = await regCall(env, "/board", {
              method: "POST",
              body: JSON.stringify({ name: board, title: board, owner: email }),
            });
            if (created && created.board) {
              meta = created.board;
              role = created.board.owner === email ? "owner" : null;
            } else if (created && created.error) {
              return html(landingPage({ user, boards: [], clientId: env.GOOGLE_CLIENT_ID, error: created.error }), 429);
            }
          }
        }

        if (!role && keyLevel === "deny") {
          return html(noAccessPage({ user, board, clientId: env.GOOGLE_CLIENT_ID }), 403);
        }

        let level = "deny";
        if (role === "owner" || role === "editor") level = "edit";
        else if (role === "viewer") level = "view";
        if (keyLevel === "edit") level = "edit";
        else if (keyLevel === "view" && level === "deny") level = "view";

        const key = url.searchParams.get("k") || "";
        const cfg = {
          board,
          view: level === "view",
          key,
          level,
          role: role || (keyLevel === "edit" ? "editor" : keyLevel === "view" ? "viewer" : null),
          canShare: role === "owner" || role === "editor",
          canManage: role === "owner",
          user: user ? { email: user.email, name: user.name, picture: user.picture } : null,
        };

        const headers = {};
        if (key) headers["set-cookie"] = `board_key=${key}; Path=/; SameSite=Lax; HttpOnly; Secure`;

        let v = "1";
        try {
          const h = await env.ASSETS.fetch(new Request(new URL("/app.js", url), { method: "HEAD" }));
          v = (h.headers.get("etag") || String(Date.now())).replace(/"/g, "");
        } catch (e) {}

        return html(boardPage({ cfg, version: v }), 200, headers);
      }

      // ------------------------------------------------------------- the API
      if (path.startsWith("/api/")) {
        return api(req, env, url);
      }

      return env.ASSETS.fetch(req);
    } catch (err) {
      return json({ error: String((err && err.message) || err) }, 500);
    }
  },
};

async function api(req, env, url) {
  const path = url.pathname;

  if (path === "/api/auth/google" && req.method === "POST") {
    const body = await req.json().catch(() => null);
    if (!body || !body.credential) return json({ error: "missing credential" }, 400);
    let claims;
    try {
      claims = await verifyGoogleIdToken(body.credential, env.GOOGLE_CLIENT_ID);
    } catch (err) {
      return json({ error: "invalid google token: " + String(err.message || err) }, 401);
    }
    const user = {
      sub: claims.sub,
      email: String(claims.email).toLowerCase(),
      name: claims.name || claims.email,
      picture: claims.picture || "",
    };
    await rememberUser(env, user);
    const token = await signSession(env, {
      sub: user.sub,
      email: user.email,
      name: user.name,
      picture: user.picture,
      exp: Math.floor(Date.now() / 1000) + 60 * 60 * 24 * 30,
    });
    const next = typeof body.next === "string" && body.next.startsWith("/") ? body.next : "/";
    return json({ ok: true, user, next }, 200, { "set-cookie": sessionCookie(token) });
  }

  if (path === "/api/auth/logout" && req.method === "POST") {
    return json({ ok: true }, 200, { "set-cookie": clearSessionCookie() });
  }

  if (path === "/api/me") {
    const user = await readSession(req, env);
    if (!user) return json({ user: null, boards: [] });
    const { boards, owned, cap } = await regCall(env, "/boards?email=" + encodeURIComponent(user.email.toLowerCase()));
    return json({ user, boards, owned, cap });
  }

  if (path === "/api/boards" && req.method === "POST") {
    const user = await readSession(req, env);
    if (!user) return json({ error: "sign in first" }, 401);
    const body = await req.json().catch(() => null);
    const name = String((body && body.name) || "").toLowerCase();
    if (!NAME_RE.test(name)) return json({ error: "board id must be a-z, 0-9, - or _ (max 32)" }, 400);
    const existing = await getBoard(env, name);
    if (existing) return json({ error: "that board id is taken" }, 409);
    const out = await regCall(env, "/board", {
      method: "POST",
      body: JSON.stringify({ name, title: (body && body.title) || name, owner: user.email.toLowerCase() }),
    });
    if (out.error) return json({ error: out.error, limit: out.limit }, out.limit ? 429 : 400);
    return json({ board: out.board });
  }

  if (path === "/api/board/meta") {
    const acc = await accessFor(env, req, url);
    if (!acc.board) return json({ error: "missing board" }, 400);
    if (acc.level === "deny") return json({ error: "no access" }, 403);
    const members = Object.entries((acc.meta && acc.meta.members) || {}).map(([email, role]) => ({ email, role }));
    let profiles = {};
    if (members.length) {
      const out = await regCall(env, "/users?emails=" + encodeURIComponent(members.map((m) => m.email).join(",")));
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
      members: members.map((m) => ({ ...m, name: (profiles[m.email] || {}).name || m.email, picture: (profiles[m.email] || {}).picture || "" })),
    });
  }

  if (path === "/api/board/member" && req.method === "POST") {
    const acc = await accessFor(env, req, url);
    if (!acc.user) return json({ error: "sign in first" }, 401);
    if (acc.role !== "owner") return json({ error: "only the owner can change access" }, 403);
    const body = await req.json().catch(() => null);
    const email = String((body && body.email) || "").trim().toLowerCase();
    if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) return json({ error: "that is not an email address" }, 400);
    const out = await regCall(env, "/member", {
      method: "POST",
      body: JSON.stringify({ board: acc.board, email, role: (body && body.role) || "viewer", actor: acc.user.email.toLowerCase() }),
    });
    if (out.error) return json({ error: out.error }, out.error.includes("limit") ? 429 : 400);
    return json({ ok: true, members: Object.entries(out.board.members).map(([e, r]) => ({ email: e, role: r })) });
  }

  if (path === "/api/board/member" && req.method === "DELETE") {
    const acc = await accessFor(env, req, url);
    if (!acc.user) return json({ error: "sign in first" }, 401);
    const email = String(url.searchParams.get("email") || "").trim().toLowerCase();
    const out = await regCall(
      env,
      "/member?board=" + encodeURIComponent(acc.board) + "&email=" + encodeURIComponent(email) + "&actor=" + encodeURIComponent(acc.user.email.toLowerCase()),
      { method: "DELETE" },
    );
    if (out.error) return json({ error: out.error }, 403);
    return json({ ok: true, members: Object.entries(out.board.members).map(([e, r]) => ({ email: e, role: r })) });
  }

  if (path === "/api/board/invite" && req.method === "POST") {
    const acc = await accessFor(env, req, url);
    if (!acc.user) return json({ error: "sign in first" }, 401);
    if (acc.level !== "edit") return json({ error: "no access" }, 403);
    const body = await req.json().catch(() => null);
    const out = await regCall(env, "/invite", {
      method: "POST",
      body: JSON.stringify({ board: acc.board, role: (body && body.role) || "viewer", actor: acc.user.email.toLowerCase() }),
    });
    if (out.error) return json({ error: out.error }, 403);
    return json({ url: url.origin + "/j/" + out.invite.token, role: out.invite.role, expiresAt: out.invite.expiresAt });
  }

  if (path === "/api/board/rename" && req.method === "POST") {
    const acc = await accessFor(env, req, url);
    if (!acc.user || acc.role !== "owner") return json({ error: "only the owner can rename" }, 403);
    const body = await req.json().catch(() => null);
    const out = await regCall(env, "/rename", {
      method: "POST",
      body: JSON.stringify({ board: acc.board, title: (body && body.title) || "", actor: acc.user.email.toLowerCase() }),
    });
    if (out.error) return json({ error: out.error }, out.error.includes("empty") ? 400 : 403);
    return json({ ok: true, title: out.board.title });
  }

  if (path === "/api/board/delete" && req.method === "POST") {
    const acc = await accessFor(env, req, url);
    // only a signed-in owner: a ?k= key link never grants delete
    if (!acc.user || acc.role !== "owner") return json({ error: "only the owner can delete a board" }, 403);
    const body = await req.json().catch(() => null);
    if (!body || body.confirm !== acc.board) return json({ error: "type the board id to confirm" }, 400);
    // wipe the scene first: if this fails the board stays registered and can be retried
    const wipe = await env.ROOM.get(env.ROOM.idFromName(acc.board)).fetch(
      new Request("https://room/internal/wipe", { method: "POST" }),
    );
    if (!wipe.ok) return json({ error: "could not clear the board, try again" }, 500);
    const out = await regCall(env, "/delete", {
      method: "POST",
      body: JSON.stringify({ board: acc.board, actor: acc.user.email.toLowerCase() }),
    });
    if (out.error) return json({ error: out.error }, 403);
    return json({ ok: true });
  }

  // ------------------------------------------------- scene / save / websocket
  const acc = await accessFor(env, req, url);
  if (acc.level === "deny") return json({ error: "denied" }, 401);
  if (path === "/api/save" && acc.level === "view") return json({ error: "read-only" }, 403);

  const id = env.ROOM.idFromName(acc.board || "board");
  const stub = env.ROOM.get(id);
  const fwd = new Request(url.toString(), req);
  fwd.headers.set("x-board-level", acc.level);
  if (acc.user) fwd.headers.set("x-user-email", acc.user.email);
  return stub.fetch(fwd);
}
