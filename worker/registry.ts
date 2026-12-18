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

import { errorText, json } from "./http";
import type { BoardRecord, InviteRecord, UserRecord } from "./types";

const ROLES = new Set(["owner", "editor", "viewer"]);
const MAX_MEMBERS = 50;
const MAX_BOARDS_OWNED = 5;

const capOf = (env: Env): number => Number(env.MAX_BOARDS_PER_USER || MAX_BOARDS_OWNED);
const norm = (email: unknown): string => String(email || "").trim().toLowerCase();
const now = (): number => Date.now();

function prop(body: unknown, key: string): unknown {
  if (body == null) return undefined;
  return (body as Record<string, unknown>)[key];
}

export class Registry {
  private ctx: DurableObjectState;
  private env: Env;

  constructor(ctx: DurableObjectState, env: Env) {
    this.ctx = ctx;
    this.env = env;
  }

  async board(name: string): Promise<BoardRecord | null> {
    return (await this.ctx.storage.get<BoardRecord>("board:" + name)) || null;
  }

  async putBoard(board: BoardRecord): Promise<BoardRecord> {
    board.updatedAt = now();
    await this.ctx.storage.put("board:" + board.name, board);
    return board;
  }

  async allBoards(): Promise<BoardRecord[]> {
    const map = await this.ctx.storage.list<BoardRecord>({ prefix: "board:" });
    return [...map.values()];
  }

  async fetch(req: Request): Promise<Response> {
    const url = new URL(req.url);
    const p = url.pathname;
    let body: unknown = null;
    if (req.method !== "GET" && req.method !== "DELETE") {
      body = await req.json().catch(() => null);
    }

    try {
      switch (p) {
        // ---------------------------------------------------------------- user
        case "/user": {
          if (req.method !== "POST" || !body) return json({ error: "bad request" }, 400);
          const sub = String(prop(body, "sub") || "");
          const email = norm(prop(body, "email"));
          if (!sub || !email) return json({ error: "bad request" }, 400);
          const prev = (await this.ctx.storage.get<Partial<UserRecord>>("user:" + sub)) || {};
          const user: UserRecord = {
            sub,
            email,
            name: (prop(body, "name") as string) || prev.name || email,
            picture: (prop(body, "picture") as string) || prev.picture || "",
            first: prev.first || now(),
            last: now(),
          };
          await this.ctx.storage.put("user:" + sub, user);
          await this.ctx.storage.put("email:" + email, sub);
          return json({ user });
        }

        case "/users": {
          const emails = String(url.searchParams.get("emails") || "")
            .split(",")
            .map(norm)
            .filter(Boolean)
            .slice(0, MAX_MEMBERS);
          const out: Record<string, { name: string; picture: string }> = {};
          for (const email of emails) {
            const sub = await this.ctx.storage.get<string>("email:" + email);
            if (!sub) continue;
            const u = await this.ctx.storage.get<UserRecord>("user:" + sub);
            if (u) out[email] = { name: u.name, picture: u.picture };
          }
          return json({ users: out });
        }

        // --------------------------------------------------------------- board
        case "/board": {
          if (req.method === "GET") {
            const name = url.searchParams.get("name") || "";
            return json({ board: await this.board(name) });
          }
          if (req.method === "POST" && body) {
            const name = String(prop(body, "name") || "");
            const email = norm(prop(body, "owner"));
            if (!name || !email) return json({ error: "bad request" }, 400);
            const existing = await this.board(name);
            if (existing) return json({ board: existing });
            const mine = (await this.allBoards()).filter((b) => b.owner === email).length;
            const cap = capOf(this.env);
            if (mine >= cap) {
              return json({ error: "board limit reached", limit: cap }, 429);
            }
            const board: BoardRecord = {
              name,
              title: String(prop(body, "title") || name).slice(0, 80),
              owner: email,
              members: { [email]: "owner" },
              createdAt: now(),
              updatedAt: now(),
            };
            await this.putBoard(board);
            return json({ board });
          }
          return json({ error: "bad request" }, 400);
        }

        case "/boards": {
          const email = norm(url.searchParams.get("email"));
          if (!email) return json({ boards: [] });
          const all = await this.allBoards();
          const boards = all
            .filter((b) => b.owner === email || (b.members && b.members[email]))
            .map((b) => {
              const summary: {
                name: string;
                title: string;
                role: string;
                updatedAt: number;
                lastEditedBy?: string;
                lastEditedAt?: number;
              } = {
                name: b.name,
                title: b.title,
                role: b.owner === email ? "owner" : b.members[email]!,
                updatedAt: b.updatedAt,
              };
              if (b.lastEditedBy) summary.lastEditedBy = b.lastEditedBy;
              if (typeof b.lastEditedAt === "number" && Number.isFinite(b.lastEditedAt)) {
                summary.lastEditedAt = b.lastEditedAt;
              }
              return summary;
            })
            .sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
          const owned = all.filter((b) => b.owner === email).length;
          return json({ boards, owned, cap: capOf(this.env) });
        }

        case "/delete": {
          if (req.method !== "POST" || !body) return json({ error: "bad request" }, 400);
          const board = await this.board(String(prop(body, "board") || ""));
          if (!board) return json({ error: "not found" }, 404);
          if (board.owner !== norm(prop(body, "actor"))) {
            return json({ error: "only the owner can delete" }, 403);
          }
          const invites = await this.ctx.storage.list<InviteRecord>({ prefix: "invite:" });
          const keys = ["board:" + board.name];
          for (const [k, v] of invites) if (v && v.board === board.name) keys.push(k);
          for (let i = 0; i < keys.length; i += 128) await this.ctx.storage.delete(keys.slice(i, i + 128));
          return json({ ok: true });
        }

        case "/rename": {
          if (req.method !== "POST" || !body) return json({ error: "bad request" }, 400);
          const board = await this.board(String(prop(body, "board") || ""));
          if (!board) return json({ error: "not found" }, 404);
          if (board.owner !== norm(prop(body, "actor"))) return json({ error: "forbidden" }, 403);
          const title = String(prop(body, "title") || "").trim().slice(0, 80);
          if (!title) return json({ error: "title cannot be empty" }, 400);
          board.title = title;
          await this.putBoard(board);
          return json({ board });
        }

        case "/touch": {
          if (req.method !== "POST" || !body) return json({ error: "bad request" }, 400);
          const board = await this.board(String(prop(body, "board") || ""));
          if (!board) return json({ error: "not found" }, 404);
          const by = String(prop(body, "by") || "").trim().slice(0, 80) || "Guest";
          const rawAt = Number(prop(body, "at"));
          const at = Number.isFinite(rawAt) && rawAt > 0 ? rawAt : now();
          board.lastEditedBy = by;
          board.lastEditedAt = at;
          await this.ctx.storage.put("board:" + board.name, board);
          return json({ ok: true, board });
        }

        // -------------------------------------------------------------- member
        case "/member": {
          if (req.method === "POST" && body) {
            const board = await this.board(String(prop(body, "board") || ""));
            if (!board) return json({ error: "not found" }, 404);
            const actor = norm(prop(body, "actor"));
            const target = norm(prop(body, "email"));
            const role = String(prop(body, "role") || "editor");
            if (!ROLES.has(role)) return json({ error: "bad role" }, 400);
            if (board.owner !== actor) return json({ error: "only the owner can change access" }, 403);
            if (target === board.owner) return json({ error: "owner role is fixed" }, 400);
            const count = Object.keys(board.members || {}).length;
            if (!board.members[target] && count >= MAX_MEMBERS) {
              return json({ error: "member limit reached", limit: MAX_MEMBERS }, 429);
            }
            board.members[target] = role;
            await this.putBoard(board);
            return json({ board });
          }
          if (req.method === "DELETE") {
            const board = await this.board(String(url.searchParams.get("board") || ""));
            if (!board) return json({ error: "not found" }, 404);
            const actor = norm(url.searchParams.get("actor"));
            const target = norm(url.searchParams.get("email"));
            if (board.owner !== actor && target !== actor) {
              return json({ error: "forbidden" }, 403);
            }
            if (target === board.owner) return json({ error: "owner cannot be removed" }, 400);
            delete board.members[target];
            await this.putBoard(board);
            return json({ board });
          }
          return json({ error: "bad request" }, 400);
        }

        // -------------------------------------------------------------- invite
        case "/invite": {
          if (req.method === "GET") {
            const token = url.searchParams.get("token") || "";
            const inv = await this.ctx.storage.get<InviteRecord>("invite:" + token);
            if (!inv) return json({ error: "not found" }, 404);
            if (inv.expiresAt && inv.expiresAt < now()) return json({ error: "expired" }, 410);
            const board = await this.board(inv.board);
            if (!board) return json({ error: "not found" }, 404);
            return json({ invite: inv, title: board.title });
          }
          if (req.method === "POST" && body) {
            const board = await this.board(String(prop(body, "board") || ""));
            if (!board) return json({ error: "not found" }, 404);
            const actor = norm(prop(body, "actor"));
            const role = String(prop(body, "role") || "viewer");
            if (!ROLES.has(role) || role === "owner") return json({ error: "bad role" }, 400);
            const allowed = board.owner === actor || (board.members[actor] === "editor" && role === "viewer");
            if (!allowed) return json({ error: "forbidden" }, 403);
            const token = crypto.randomUUID().replace(/-/g, "");
            const inv: InviteRecord = {
              token,
              board: board.name,
              role,
              createdBy: actor,
              createdAt: now(),
              expiresAt: now() + 1000 * 60 * 60 * 24 * 14,
            };
            await this.ctx.storage.put("invite:" + token, inv);
            return json({ invite: inv });
          }
          return json({ error: "bad request" }, 400);
        }

        case "/join": {
          if (req.method !== "POST" || !body) return json({ error: "bad request" }, 400);
          const token = String(prop(body, "token") || "");
          const inv = await this.ctx.storage.get<InviteRecord>("invite:" + token);
          if (!inv) return json({ error: "not found" }, 404);
          if (inv.expiresAt && inv.expiresAt < now()) return json({ error: "expired" }, 410);
          const board = await this.board(inv.board);
          if (!board) return json({ error: "not found" }, 404);
          const email = norm(prop(body, "email"));
          if (!email) return json({ error: "bad request" }, 400);
          if (email !== board.owner && !board.members[email]) {
            if (Object.keys(board.members || {}).length >= MAX_MEMBERS) {
              return json({ error: "member limit reached" }, 429);
            }
            board.members[email] = inv.role;
            await this.putBoard(board);
          }
          return json({ board: { name: board.name, title: board.title, role: board.members[email] } });
        }

        default:
          return json({ error: "not found" }, 404);
      }
    } catch (err) {
      return json({ error: errorText(err) }, 500);
    }
  }
}
