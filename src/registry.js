/**
 * Registry Durable Object: the account and permission store.
 *
 *   users    sub -> {sub,email,name,picture,first,last}
 *   boards   name -> {name,title,owner,members:{email:role},createdAt,updatedAt}
 *   invites  token -> {board,role,createdBy,createdAt,expiresAt}
 *
 * Only the Worker talks to this object (it is never exposed to a browser), so
 * every request here is already authenticated by the caller.
 */

const ROLES = new Set(["owner", "editor", "viewer"]);
const MAX_MEMBERS = 50;
const MAX_BOARDS_OWNED = 5;

const capOf = (env) => Number(env.MAX_BOARDS_PER_USER || MAX_BOARDS_OWNED);
const norm = (email) => String(email || "").trim().toLowerCase();
const now = () => Date.now();

export class Registry {
  constructor(ctx, env) {
    this.ctx = ctx;
    this.env = env;
  }

  json(obj, status = 200) {
    return new Response(JSON.stringify(obj), {
      status,
      headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" },
    });
  }

  async board(name) {
    return (await this.ctx.storage.get("board:" + name)) || null;
  }

  async putBoard(board) {
    board.updatedAt = now();
    await this.ctx.storage.put("board:" + board.name, board);
    return board;
  }

  async allBoards() {
    const map = await this.ctx.storage.list({ prefix: "board:" });
    return [...map.values()];
  }

  async fetch(req) {
    const url = new URL(req.url);
    const p = url.pathname;
    let body = null;
    if (req.method !== "GET" && req.method !== "DELETE") {
      body = await req.json().catch(() => null);
    }

    try {
      switch (p) {
        // ---------------------------------------------------------------- user
        case "/user": {
          if (req.method !== "POST" || !body) return this.json({ error: "bad request" }, 400);
          const sub = String(body.sub || "");
          const email = norm(body.email);
          if (!sub || !email) return this.json({ error: "bad request" }, 400);
          const prev = (await this.ctx.storage.get("user:" + sub)) || {};
          const user = {
            sub,
            email,
            name: body.name || prev.name || email,
            picture: body.picture || prev.picture || "",
            first: prev.first || now(),
            last: now(),
          };
          await this.ctx.storage.put("user:" + sub, user);
          await this.ctx.storage.put("email:" + email, sub);
          return this.json({ user });
        }

        case "/users": {
          const emails = String(url.searchParams.get("emails") || "")
            .split(",")
            .map(norm)
            .filter(Boolean)
            .slice(0, MAX_MEMBERS);
          const out = {};
          for (const email of emails) {
            const sub = await this.ctx.storage.get("email:" + email);
            if (!sub) continue;
            const u = await this.ctx.storage.get("user:" + sub);
            if (u) out[email] = { name: u.name, picture: u.picture };
          }
          return this.json({ users: out });
        }

        // --------------------------------------------------------------- board
        case "/board": {
          if (req.method === "GET") {
            const name = url.searchParams.get("name") || "";
            return this.json({ board: await this.board(name) });
          }
          if (req.method === "POST" && body) {
            const name = String(body.name || "");
            const email = norm(body.owner);
            if (!name || !email) return this.json({ error: "bad request" }, 400);
            const existing = await this.board(name);
            if (existing) return this.json({ board: existing });
            const mine = (await this.allBoards()).filter((b) => b.owner === email).length;
            const cap = capOf(this.env);
            if (mine >= cap) {
              return this.json({ error: "board limit reached", limit: cap }, 429);
            }
            const board = {
              name,
              title: String(body.title || name).slice(0, 80),
              owner: email,
              members: { [email]: "owner" },
              createdAt: now(),
              updatedAt: now(),
            };
            await this.putBoard(board);
            return this.json({ board });
          }
          return this.json({ error: "bad request" }, 400);
        }

        case "/boards": {
          const email = norm(url.searchParams.get("email"));
          if (!email) return this.json({ boards: [] });
          const all = await this.allBoards();
          const boards = all
            .filter((b) => b.owner === email || (b.members && b.members[email]))
            .map((b) => ({
              name: b.name,
              title: b.title,
              role: b.owner === email ? "owner" : b.members[email],
              updatedAt: b.updatedAt,
            }))
            .sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
          const owned = all.filter((b) => b.owner === email).length;
          return this.json({ boards, owned, cap: capOf(this.env) });
        }

        case "/delete": {
          if (req.method !== "POST" || !body) return this.json({ error: "bad request" }, 400);
          const board = await this.board(String(body.board || ""));
          if (!board) return this.json({ error: "not found" }, 404);
          if (board.owner !== norm(body.actor)) return this.json({ error: "only the owner can delete" }, 403);
          const invites = await this.ctx.storage.list({ prefix: "invite:" });
          const keys = ["board:" + board.name];
          for (const [k, v] of invites) if (v && v.board === board.name) keys.push(k);
          for (let i = 0; i < keys.length; i += 128) await this.ctx.storage.delete(keys.slice(i, i + 128));
          return this.json({ ok: true });
        }

        case "/rename": {
          if (req.method !== "POST" || !body) return this.json({ error: "bad request" }, 400);
          const board = await this.board(String(body.board || ""));
          if (!board) return this.json({ error: "not found" }, 404);
          if (board.owner !== norm(body.actor)) return this.json({ error: "forbidden" }, 403);
          const title = String(body.title || "").trim().slice(0, 80);
          if (!title) return this.json({ error: "title cannot be empty" }, 400);
          board.title = title;
          await this.putBoard(board);
          return this.json({ board });
        }

        // -------------------------------------------------------------- member
        case "/member": {
          if (req.method === "POST" && body) {
            const board = await this.board(String(body.board || ""));
            if (!board) return this.json({ error: "not found" }, 404);
            const actor = norm(body.actor);
            const target = norm(body.email);
            const role = String(body.role || "editor");
            if (!ROLES.has(role)) return this.json({ error: "bad role" }, 400);
            if (board.owner !== actor) return this.json({ error: "only the owner can change access" }, 403);
            if (target === board.owner) return this.json({ error: "owner role is fixed" }, 400);
            const count = Object.keys(board.members || {}).length;
            if (!board.members[target] && count >= MAX_MEMBERS) {
              return this.json({ error: "member limit reached", limit: MAX_MEMBERS }, 429);
            }
            board.members[target] = role;
            await this.putBoard(board);
            return this.json({ board });
          }
          if (req.method === "DELETE") {
            const board = await this.board(String(url.searchParams.get("board") || ""));
            if (!board) return this.json({ error: "not found" }, 404);
            const actor = norm(url.searchParams.get("actor"));
            const target = norm(url.searchParams.get("email"));
            if (board.owner !== actor && target !== actor) {
              return this.json({ error: "forbidden" }, 403);
            }
            if (target === board.owner) return this.json({ error: "owner cannot be removed" }, 400);
            delete board.members[target];
            await this.putBoard(board);
            return this.json({ board });
          }
          return this.json({ error: "bad request" }, 400);
        }

        // -------------------------------------------------------------- invite
        case "/invite": {
          if (req.method === "GET") {
            const token = url.searchParams.get("token") || "";
            const inv = await this.ctx.storage.get("invite:" + token);
            if (!inv) return this.json({ error: "not found" }, 404);
            if (inv.expiresAt && inv.expiresAt < now()) return this.json({ error: "expired" }, 410);
            const board = await this.board(inv.board);
            if (!board) return this.json({ error: "not found" }, 404);
            return this.json({ invite: inv, title: board.title });
          }
          if (req.method === "POST" && body) {
            const board = await this.board(String(body.board || ""));
            if (!board) return this.json({ error: "not found" }, 404);
            const actor = norm(body.actor);
            const role = String(body.role || "viewer");
            if (!ROLES.has(role) || role === "owner") return this.json({ error: "bad role" }, 400);
            const allowed = board.owner === actor || (board.members[actor] === "editor" && role === "viewer");
            if (!allowed) return this.json({ error: "forbidden" }, 403);
            const token = crypto.randomUUID().replace(/-/g, "");
            const inv = { token, board: board.name, role, createdBy: actor, createdAt: now(), expiresAt: now() + 1000 * 60 * 60 * 24 * 14 };
            await this.ctx.storage.put("invite:" + token, inv);
            return this.json({ invite: inv });
          }
          return this.json({ error: "bad request" }, 400);
        }

        case "/join": {
          if (req.method !== "POST" || !body) return this.json({ error: "bad request" }, 400);
          const token = String(body.token || "");
          const inv = await this.ctx.storage.get("invite:" + token);
          if (!inv) return this.json({ error: "not found" }, 404);
          if (inv.expiresAt && inv.expiresAt < now()) return this.json({ error: "expired" }, 410);
          const board = await this.board(inv.board);
          if (!board) return this.json({ error: "not found" }, 404);
          const email = norm(body.email);
          if (!email) return this.json({ error: "bad request" }, 400);
          if (email !== board.owner && !board.members[email]) {
            if (Object.keys(board.members || {}).length >= MAX_MEMBERS) {
              return this.json({ error: "member limit reached" }, 429);
            }
            board.members[email] = inv.role;
            await this.putBoard(board);
          }
          return this.json({ board: { name: board.name, title: board.title, role: board.members[email] } });
        }

        default:
          return this.json({ error: "not found" }, 404);
      }
    } catch (err) {
      return this.json({ error: String(err && err.message ? err.message : err) }, 500);
    }
  }
}
