import { SELF } from "cloudflare:test";

/** Fixed test-only secrets from vitest.config.ts. Never real credentials. */
export const TEST_EDIT_KEY = "test-edit-key";
export const TEST_VIEW_KEY = "test-view-key";
export const TEST_SESSION_SECRET = "test-session-secret-0123456789abcdef";

export const BASE = "https://board.test";

export interface TestUser {
  sub: string;
  email: string;
  name: string;
  picture: string;
}

let counter = 0;

export function makeUser(label = "user", domain = "example.com"): TestUser {
  counter += 1;
  const id = `${counter}-${Math.random().toString(36).slice(2, 8)}`;
  return {
    sub: `sub-${label}-${id}`,
    email: `${label}-${id}@${domain}`,
    name: `${label} ${id}`,
    picture: `https://example.com/${label}-${id}.png`,
  };
}

export function makeBoardName(prefix = "board"): string {
  const id = crypto.randomUUID().replace(/-/g, "").slice(0, 10);
  return `${prefix}-${id}`;
}

const encoder = new TextEncoder();

function b64u(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

export async function mintSessionToken(
  user: Pick<TestUser, "sub" | "email"> & Partial<TestUser>,
  opts: { secret?: string; exp?: number | null; extra?: Record<string, unknown> } = {},
): Promise<string> {
  const payload: Record<string, unknown> = {
    sub: user.sub,
    email: user.email,
    name: user.name ?? user.email,
    picture: user.picture ?? "",
    exp: opts.exp === undefined ? Math.floor(Date.now() / 1000) + 3600 : opts.exp,
    ...(opts.extra || {}),
  };
  if (opts.exp === null) delete payload.exp;
  const body = b64u(encoder.encode(JSON.stringify(payload)));
  const key = await crypto.subtle.importKey(
    "raw",
    encoder.encode(opts.secret ?? TEST_SESSION_SECRET),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const sig = await crypto.subtle.sign("HMAC", key, encoder.encode(body));
  return `${body}.${b64u(new Uint8Array(sig))}`;
}

export async function sessionCookie(
  user: Pick<TestUser, "sub" | "email"> & Partial<TestUser>,
  opts: { secret?: string; exp?: number | null; extra?: Record<string, unknown> } = {},
): Promise<string> {
  return `crab_session=${await mintSessionToken(user, opts)}`;
}

export function url(path: string): string {
  return path.startsWith("http") ? path : BASE + path;
}

export function fetchWorker(path: string, init: RequestInit = {}): Promise<Response> {
  return SELF.fetch(url(path), init);
}

export function jsonRequest(method: string, body: unknown, cookie?: string): RequestInit {
  const headers: Record<string, string> = { "content-type": "application/json" };
  if (cookie) headers.Cookie = cookie;
  return { method, headers, body: JSON.stringify(body) };
}

export function requestWithCookie(method: string, cookie?: string, headers: Record<string, string> = {}): RequestInit {
  const all: Record<string, string> = { ...headers };
  if (cookie) all.Cookie = cookie;
  return { method, headers: all };
}

export async function createBoard(
  owner: TestUser,
  opts: { name?: string; title?: string } = {},
): Promise<{ name: string; title: string; cookie: string; response: Response; data: unknown }> {
  const name = opts.name ?? makeBoardName();
  const cookie = await sessionCookie(owner);
  const response = await fetchWorker("/api/boards", jsonRequest("POST", { name, title: opts.title ?? name }, cookie));
  const text = await response.clone().text();
  if (response.status !== 200) {
    throw new Error(`createBoard failed (${response.status}): ${text}`);
  }
  const data = JSON.parse(text) as { board: { name: string; title: string } };
  return { name: data.board.name, title: data.board.title, cookie, response, data };
}

export async function rememberUser(user: TestUser): Promise<string> {
  const cookie = await sessionCookie(user);
  const res = await fetchWorker("/", { headers: { Cookie: cookie } });
  if (res.status !== 200) throw new Error(`rememberUser failed: ${res.status}`);
  return cookie;
}

export async function invite(
  owner: TestUser,
  board: string,
  role = "viewer",
  cookie?: string,
): Promise<{ token: string; url: string; role: string; expiresAt: number; response: Response }> {
  const c = cookie ?? (await sessionCookie(owner));
  const response = await fetchWorker(`/api/board/invite?board=${encodeURIComponent(board)}`, jsonRequest("POST", { role }, c));
  const data = (await response.json()) as { url?: string; role?: string; expiresAt?: number; error?: string };
  if (response.status !== 200 || !data.url) {
    throw new Error(`invite failed (${response.status}): ${JSON.stringify(data)}`);
  }
  const token = data.url.split("/j/")[1];
  return { token, url: data.url, role: data.role!, expiresAt: data.expiresAt!, response };
}

export async function joinViaInvite(cookie: string, token: string): Promise<Response> {
  return fetchWorker(`/j/${token}`, { headers: { Cookie: cookie }, redirect: "manual" });
}

export interface TestSocket<T = Record<string, unknown>> {
  ws: WebSocket;
  messages: unknown[];
  next: (predicate?: (msg: T) => boolean, timeoutMs?: number) => Promise<T>;
  closed: Promise<{ code: number; reason: string }>;
  send: (msg: unknown) => void;
  close: () => void;
}

const activeSockets: TestSocket[] = [];

export async function openSocket<T = Record<string, unknown>>(
  path: string,
  opts: { cookie?: string; headers?: Record<string, string> } = {},
): Promise<TestSocket<T>> {
  const headers: Record<string, string> = { ...(opts.headers || {}), Upgrade: "websocket" };
  if (opts.cookie) headers.Cookie = opts.cookie;
  const response = await fetchWorker(path, { headers });
  const ws = (response as Response & { webSocket?: WebSocket }).webSocket;
  if (response.status !== 101 || !ws) {
    throw new Error(`websocket upgrade failed (${response.status}): ${await response.text().catch(() => "")}`);
  }
  ws.accept();

  const messages: unknown[] = [];
  const queue: unknown[] = [];
  let closedInfo: { code: number; reason: string } | null = null;
  let resolveClosed!: (value: { code: number; reason: string }) => void;
  const closed = new Promise<{ code: number; reason: string }>((resolve) => {
    resolveClosed = resolve;
  });

  type Waiter = {
    predicate: (msg: unknown) => boolean;
    resolve: (msg: unknown) => void;
    reject: (err: Error) => void;
    timer: ReturnType<typeof setTimeout>;
  };
  const waiters: Waiter[] = [];

  const flush = () => {
    for (let i = 0; i < waiters.length; ) {
      const waiter = waiters[i];
      const idx = queue.findIndex((msg) => waiter.predicate(msg));
      if (idx >= 0) {
        const [msg] = queue.splice(idx, 1);
        waiters.splice(i, 1);
        clearTimeout(waiter.timer);
        waiter.resolve(msg);
      } else {
        i += 1;
      }
    }
  };

  ws.addEventListener("message", (event) => {
    let parsed: unknown;
    try {
      parsed = JSON.parse(String(event.data));
    } catch {
      parsed = event.data;
    }
    messages.push(parsed);
    queue.push(parsed);
    flush();
  });

  ws.addEventListener("close", (event) => {
    closedInfo = { code: event.code, reason: event.reason };
    resolveClosed(closedInfo);
    for (const waiter of waiters.splice(0)) {
      clearTimeout(waiter.timer);
      waiter.reject(new Error(`socket closed (${event.code} ${event.reason}); messages=${JSON.stringify(messages)}`));
    }
  });

  const client: TestSocket<T> = {
    ws,
    messages,
    closed,
    next(predicate = () => true, timeoutMs = 3000): Promise<T> {
      const idx = queue.findIndex((msg) => predicate(msg as T));
      if (idx >= 0) {
        const [msg] = queue.splice(idx, 1);
        return Promise.resolve(msg as T);
      }
      if (closedInfo) {
        return Promise.reject(new Error(`socket already closed (${closedInfo.code} ${closedInfo.reason}); messages=${JSON.stringify(messages)}`));
      }
      return new Promise<T>((resolve, reject) => {
        const timer = setTimeout(() => {
          const i = waiters.indexOf(waiter);
          if (i >= 0) waiters.splice(i, 1);
          reject(new Error(`socket timeout after ${timeoutMs}ms; messages=${JSON.stringify(messages)}`));
        }, timeoutMs);
        const waiter: Waiter = {
          predicate: (msg) => predicate(msg as T),
          resolve: (msg) => resolve(msg as T),
          reject,
          timer,
        };
        waiters.push(waiter);
      });
    },
    send(msg: unknown) {
      ws.send(JSON.stringify(msg));
    },
    close() {
      try {
        ws.close();
      } catch {
        // already closed
      }
    },
  };
  activeSockets.push(client as TestSocket);
  return client;
}

export async function closeAllSockets(): Promise<void> {
  for (const socket of activeSockets.splice(0)) socket.close();
  // Let close events propagate before test storage resets.
  await new Promise((resolve) => setTimeout(resolve, 0));
}

export function headerValues(res: Response, name: string): string[] {
  const headers = res.headers as Headers & { getSetCookie?: () => string[] };
  if (typeof headers.getSetCookie === "function") return headers.getSetCookie();
  const single = res.headers.get(name);
  return single ? [single] : [];
}
