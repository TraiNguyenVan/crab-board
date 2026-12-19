/**
 * Preview-only E2E fixtures.
 *
 * These fixtures are used only by the preview project (BASE_URL points at
 * https://crab-board-preview.<subdomain>.workers.dev). They:
 *   - mint short-lived sessions for dedicated test emails with the preview
 *     SESSION_SECRET from $CRAB_SECRETS_DIR/.keys.preview (never logged);
 *   - create ephemeral `e2e-*` boards through the real preview API and delete
 *     them after each test (and any stale `e2e-*` boards before it);
 *   - keep credentials out of traces, test output and error messages;
 *   - refuse to send requests anywhere except the preview origin.
 *
 * Local dummy tests (board.spec.ts) never import this module.
 */
import { createHmac, createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { test as base, expect, type Browser, type BrowserContext } from "@playwright/test";
import { assertPreviewBase } from "./preview-host";

export const OWNER_EMAIL = "preview-e2e-owner@example.test";
export const VIEWER_EMAIL = "preview-e2e-viewer@example.test";
export const EDITOR_EMAIL = "preview-e2e-editor@example.test";

const BOARD_NAME_RE = /^[a-z0-9][a-z0-9_-]{0,31}$/;
const EMAIL_RE = /^[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}$/i;
const MAX_SESSION_MINUTES = 24 * 60;

export interface PreviewKeys {
  BOARD_KEY: string;
  VIEW_KEY: string;
  SESSION_SECRET: string;
}

export interface ApiResult {
  status: number;
  json: unknown;
  text: string;
}

export interface SessionOptions {
  minutes?: number;
  name?: string;
}

export interface PreviewFixture {
  baseUrl: string;
  ownerEmail: string;
  viewerEmail: string;
  editorEmail: string;
  ownerCookie: string;
  viewerCookie: string;
  editorCookie: string;
  /** Values that must never appear in test output or errors. */
  secrets: string[];
  mint(email: string, opts?: SessionOptions): string;
  api(path: string, opts?: { method?: string; cookie?: string; body?: unknown }): Promise<ApiResult>;
  get(path: string, cookie?: string): Promise<ApiResult>;
  post(path: string, cookie: string, body: unknown): Promise<ApiResult>;
}

export interface EphemeralBoard {
  name: string;
  title: string;
  ownerEmail: string;
  ownerCookie: string;
}

export type BoardFactory = (opts?: { title?: string; owner?: string }) => Promise<EphemeralBoard>;

function secretsDir(): string {
  const fromEnv = (process.env.CRAB_SECRETS_DIR || "").trim();
  return fromEnv || join(homedir(), "crab-board");
}

/** Read the preview keys file. Error messages never include file contents. */
export function readPreviewKeys(): PreviewKeys {
  const file = join(secretsDir(), ".keys.preview");
  if (!existsSync(file)) {
    throw new Error(`missing preview keys file ${file} (set CRAB_SECRETS_DIR)`);
  }
  const parsed: Record<string, string> = {};
  for (const line of readFileSync(file, "utf8").split(/\r?\n/)) {
    const match = /^\s*([A-Z_]+)\s*=\s*(.*?)\s*$/.exec(line);
    if (match) parsed[match[1]] = match[2].replace(/^['"]|['"]$/g, "");
  }
  const values = {
    BOARD_KEY: parsed.BOARD_KEY || "",
    VIEW_KEY: parsed.VIEW_KEY || "",
    SESSION_SECRET: parsed.SESSION_SECRET || "",
  };
  for (const key of ["BOARD_KEY", "VIEW_KEY", "SESSION_SECRET"] as const) {
    if (!values[key]) throw new Error(`preview keys file is missing ${key}`);
  }
  return values;
}

/** Same cookie format as worker/auth.ts: base64url(json).base64url(hmac-sha256). */
export function mintSessionToken(email: string, secret: string, opts: SessionOptions = {}): string {
  if (!EMAIL_RE.test(email)) throw new Error("invalid test email for preview session");
  if (!secret) throw new Error("preview SESSION_SECRET is empty");
  const minutes = opts.minutes ?? 30;
  if (!Number.isFinite(minutes) || minutes <= 0 || minutes > MAX_SESSION_MINUTES) {
    throw new Error(`session lifetime must be between 1 and ${MAX_SESSION_MINUTES} minutes`);
  }
  const normalized = email.toLowerCase();
  const now = Math.floor(Date.now() / 1000);
  const payload = {
    sub: "preview-e2e-" + createHash("sha256").update(normalized).digest("hex").slice(0, 16),
    email: normalized,
    name: opts.name || "Preview E2E",
    picture: "",
    exp: now + Math.round(minutes * 60),
  };
  const body = Buffer.from(JSON.stringify(payload)).toString("base64url");
  const signature = createHmac("sha256", secret).update(body).digest("base64url");
  return `${body}.${signature}`;
}

/** Replace every known secret value in a string before it reaches logs/errors. */
export function redactSecrets(value: string, secrets: string[]): string {
  let out = value;
  const unique = [...new Set(secrets.filter((s) => typeof s === "string" && s.length >= 4))].sort((a, b) => b.length - a.length);
  for (const secret of unique) out = out.split(secret).join("[redacted]");
  return out;
}

/**
 * Small fetch wrapper bound to the preview origin. It never follows redirects
 * and never includes cookies or response bodies in thrown errors.
 */
export async function apiFetch(
  baseUrl: string,
  path: string,
  opts: { method?: string; cookie?: string; body?: unknown } = {},
): Promise<ApiResult> {
  const method = (opts.method || "GET").toUpperCase();
  let url: URL;
  try {
    url = new URL(path, baseUrl);
  } catch {
    throw new Error("invalid preview API path");
  }
  if (url.origin !== baseUrl) {
    throw new Error("refusing preview API request outside the preview origin");
  }
  const headers: Record<string, string> = {};
  if (opts.cookie) headers.Cookie = `crab_session=${opts.cookie}`;
  if (opts.body !== undefined) headers["content-type"] = "application/json";
  let res: Response;
  try {
    res = await fetch(url, {
      method,
      headers,
      body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
      redirect: "manual",
    });
  } catch (err) {
    const name = err instanceof Error ? err.name : "network error";
    throw new Error(`preview request failed: ${method} ${url.pathname} (${name})`);
  }
  const text = await res.text();
  let json: unknown;
  try {
    json = text ? JSON.parse(text) : undefined;
  } catch {
    json = undefined;
  }
  return { status: res.status, json, text };
}

export async function attachPreviewSession(context: BrowserContext, baseUrl: string, token: string): Promise<void> {
  await context.addCookies([
    { name: "crab_session", value: token, url: baseUrl, httpOnly: true, secure: true, sameSite: "Lax" },
  ]);
}

/**
 * Abort and record any request that leaves the preview origin. The returned
 * list holds only origin + pathname (never query strings or headers).
 */
export function guardPreviewOrigin(context: BrowserContext, baseUrl: string): string[] {
  const blocked: string[] = [];
  const allowed = new URL(baseUrl).origin;
  void context.route("**/*", async (route) => {
    const requestUrl = route.request().url();
    let parsed: URL;
    try {
      parsed = new URL(requestUrl);
    } catch {
      blocked.push("invalid-url");
      return route.abort();
    }
    if (parsed.protocol === "data:" || parsed.protocol === "blob:" || parsed.protocol === "about:") {
      return route.continue();
    }
    if (parsed.origin === allowed) return route.continue();
    blocked.push(`${parsed.origin}${parsed.pathname}`);
    return route.abort();
  });
  return blocked;
}

export async function newPreviewContext(
  browser: Browser,
  preview: PreviewFixture,
  sessionToken?: string,
): Promise<{ context: BrowserContext; blocked: string[] }> {
  const context = await browser.newContext({ baseURL: preview.baseUrl, viewport: { width: 1280, height: 800 } });
  if (sessionToken) await attachPreviewSession(context, preview.baseUrl, sessionToken);
  const blocked = guardPreviewOrigin(context, preview.baseUrl);
  return { context, blocked };
}

async function deleteBoard(preview: PreviewFixture, name: string, cookie: string): Promise<ApiResult> {
  return preview.post(`/api/board/delete?board=${encodeURIComponent(name)}`, cookie, { confirm: name });
}

/** Remove leftover e2e-* boards owned by the fixture owner so the cap never blocks a run. */
async function cleanupStaleBoards(preview: PreviewFixture): Promise<void> {
  const me = await preview.get("/api/me", preview.ownerCookie);
  if (me.status !== 200) {
    throw new Error(`preview /api/me rejected the fixture session (status ${me.status}); check preview SESSION_SECRET`);
  }
  const data = me.json as { user?: unknown; boards?: Array<{ name?: unknown; role?: unknown }> } | undefined;
  if (!data || !data.user) {
    throw new Error("preview SESSION_SECRET in .keys.preview was not accepted for the E2E owner session");
  }
  for (const board of Array.isArray(data.boards) ? data.boards : []) {
    if (
      board &&
      board.role === "owner" &&
      typeof board.name === "string" &&
      // A concurrent preview run may still be using a freshly created board.
      /^e2e-[a-z0-9]{8,10}-[0-9]+-[a-z0-9]{4}$/.test(board.name) &&
      Number.parseInt(board.name.split("-")[1]!, 36) < Date.now() - 60 * 60_000 &&
      BOARD_NAME_RE.test(board.name)
    ) {
      await deleteBoard(preview, board.name, preview.ownerCookie);
    }
  }
}

function uniqueBoardName(seq: number): string {
  const stamp = Date.now().toString(36);
  const rand = Math.random().toString(36).slice(2, 6);
  return `e2e-${stamp}-${seq}-${rand}`.toLowerCase();
}

export const test = base.extend<{ preview: PreviewFixture; boardFactory: BoardFactory }>({
  preview: async ({}, use) => {
    const baseUrl = assertPreviewBase(process.env.BASE_URL);
    const keys = readPreviewKeys();
    const secrets: string[] = [keys.SESSION_SECRET, keys.BOARD_KEY, keys.VIEW_KEY];
    const mint = (email: string, opts: SessionOptions = {}): string => {
      const token = mintSessionToken(email, keys.SESSION_SECRET, opts);
      secrets.push(token);
      return token;
    };
    const ownerCookie = mint(OWNER_EMAIL);
    const viewerCookie = mint(VIEWER_EMAIL);
    const editorCookie = mint(EDITOR_EMAIL);
    const api: PreviewFixture["api"] = (path, opts = {}) => {
      const cookie = opts.cookie;
      return apiFetch(baseUrl, path, { method: opts.method, cookie, body: opts.body });
    };
    const fixture: PreviewFixture = {
      baseUrl,
      ownerEmail: OWNER_EMAIL,
      viewerEmail: VIEWER_EMAIL,
      editorEmail: EDITOR_EMAIL,
      ownerCookie,
      viewerCookie,
      editorCookie,
      secrets,
      mint,
      api,
      get: (path, cookie) => api(path, { cookie }),
      post: (path, cookie, body) => api(path, { method: "POST", cookie, body }),
    };
    await use(fixture);
  },

  boardFactory: async ({ preview }, use) => {
    await cleanupStaleBoards(preview);
    let seq = 0;
    const created: EphemeralBoard[] = [];
    const factory: BoardFactory = async (opts = {}) => {
      seq += 1;
      const ownerEmail = (opts.owner || preview.ownerEmail).toLowerCase();
      const ownerCookie = ownerEmail === preview.ownerEmail ? preview.ownerCookie : preview.mint(ownerEmail);
      const name = uniqueBoardName(seq);
      const title = opts.title || "Preview E2E board";
      const res = await preview.post("/api/boards", ownerCookie, { name, title });
      if (res.status === 429) {
        throw new Error("preview board cap reached for the E2E owner; delete leftover e2e-* boards");
      }
      if (res.status !== 200) {
        throw new Error(`creating preview test board failed (status ${res.status})`);
      }
      const board: EphemeralBoard = { name, title, ownerEmail, ownerCookie };
      created.push(board);
      return board;
    };
    await use(factory);
    for (const board of created.reverse()) {
      try {
        await deleteBoard(preview, board.name, board.ownerCookie);
      } catch {
        // best effort cleanup; stale e2e-* boards are removed on the next run
      }
    }
  },
});

export { expect };
