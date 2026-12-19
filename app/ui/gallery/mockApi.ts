/**
 * In-memory stand-in for the board API, used only by the /dev/ui gallery. It patches
 * window.fetch for /api/board/* and /api/auth/logout so the real components and the real
 * TanStack Query hooks run against it (latency, failures and all).
 */
import type { BoardMetaResponse, BootConfig, Member, Role } from "../../../shared/api";

export type Persona = "owner" | "editor" | "viewer" | "guest";

export const BOARD_ID = "design-crit-7f3a";

const PEOPLE: Member[] = [
  { email: "mai.tran@gmail.com", role: "owner", name: "Mai Tran", picture: "" },
  { email: "jonas.keller@gmail.com", role: "editor", name: "Jonas Keller", picture: "" },
  { email: "priya.n@gmail.com", role: "editor", name: "Priya Nair", picture: "" },
  { email: "sam@example.org", role: "viewer", name: "", picture: "" },
  { email: "ana.ruiz@gmail.com", role: "viewer", name: "Ana Ruiz", picture: "data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 36 36'%3E%3Crect width='36' height='36' fill='%23f1c27d'/%3E%3Ccircle cx='18' cy='15' r='6' fill='%23333'/%3E%3Cpath d='M6 36c0-8 5-12 12-12s12 4 12 12z' fill='%23333'/%3E%3C/svg%3E" },
];

export const ME: Record<Persona, Member | null> = {
  owner: PEOPLE[0]!,
  editor: PEOPLE[1]!,
  viewer: PEOPLE[4]!,
  guest: null,
};

export function configFor(persona: Persona): BootConfig {
  const me = ME[persona];
  const role: Role | null = me ? me.role : null;
  return {
    board: BOARD_ID,
    view: persona === "viewer" || persona === "guest",
    key: persona === "guest" ? "k-demo-key" : "",
    level: persona === "viewer" || persona === "guest" ? "view" : "edit",
    role,
    canShare: persona === "owner" || persona === "editor",
    canManage: persona === "owner",
    user: me ? { email: me.email, name: me.name, picture: me.picture } : null,
  };
}

export interface MockControl {
  latency: number;
  failNext: boolean;
  empty: boolean;
}

interface Db {
  title: string;
  members: Member[];
}

export function createDb(empty = false): Db {
  return { title: "Design crit · spring", members: empty ? [PEOPLE[0]!] : PEOPLE.map((p) => ({ ...p })) };
}

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Mutable state the gallery page edits and the fake fetch reads. */
export const mock = {
  db: createDb(),
  persona: "owner" as Persona,
  ctl: { latency: 350, failNext: false, empty: false } as MockControl,
  onRequest: (_line: string) => {},
};

let installed = false;
/** Patches window.fetch once (at module load, before any component can fetch). */
export function installMockApi() {
  if (installed) return;
  installed = true;
  const real = window.fetch.bind(window);
  window.fetch = async (input, init) => {
    const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url, location.href);
    if (!url.pathname.startsWith("/api/")) return real(input, init);
    const method = (init?.method ?? "GET").toUpperCase();
    const body = init?.body ? JSON.parse(String(init.body)) : {};
    mock.onRequest(`${method} ${url.pathname}${url.search}`);
    await wait(mock.ctl.latency);
    if (mock.ctl.failNext) {
      mock.ctl.failNext = false;
      mock.onRequest("(failed on purpose)");
      return json({ error: "The server said no (mock failure)." }, 500);
    }
    const db = mock.db;
    const persona = mock.persona;
    const me = ME[persona];
    const myRole = me ? (db.members.find((m) => m.email === me.email)?.role ?? null) : persona === "guest" ? "viewer" : null;

    if (url.pathname === "/api/board/meta") {
      const cfg = configFor(persona);
      const meta: BoardMetaResponse = {
        board: BOARD_ID,
        title: db.title,
        owner: PEOPLE[0]!.email,
        role: myRole,
        level: cfg.level,
        canShare: cfg.canShare,
        canManage: cfg.canManage,
        signedIn: !!me,
        members: db.members.map((m) => ({ ...m })),
      };
      return json(meta);
    }
    if (url.pathname === "/api/board/rename") {
      if (!String(body.title ?? "").trim()) return json({ error: "Title cannot be empty." }, 400);
      db.title = String(body.title).trim();
      return json({ ok: true, title: db.title });
    }
    if (url.pathname === "/api/board/member" && method === "POST") {
      const email = String(body.email).toLowerCase();
      const existing = db.members.find((m) => m.email === email);
      if (existing) existing.role = body.role;
      else db.members.push({ email, role: body.role, name: "", picture: "" });
      return json({ ok: true, members: db.members.map(({ email, role }) => ({ email, role })) });
    }
    if (url.pathname === "/api/board/member" && method === "DELETE") {
      const email = url.searchParams.get("email");
      db.members = db.members.filter((m) => m.email !== email);
      return json({ ok: true, members: db.members.map(({ email, role }) => ({ email, role })) });
    }
    if (url.pathname === "/api/board/invite") {
      const token = Math.random().toString(36).slice(2, 12);
      return json({ url: `${location.origin}/j/${token}`, role: body.role, expiresAt: Date.now() + 14 * 864e5 });
    }
    if (url.pathname === "/api/board/delete") {
      if (body.confirm !== BOARD_ID) return json({ error: "Type the board id exactly to delete it." }, 400);
      return json({ ok: true });
    }
    if (url.pathname === "/api/auth/logout") return json({ ok: true });
    return json({ error: "Not found" }, 404);
  };
}
