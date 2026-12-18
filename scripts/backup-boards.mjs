#!/usr/bin/env node
/**
 * Read-only backup of boards: the registry list from /api/me and each board's
 * /api/scene, written to a private directory (mode 700, files 600).
 *
 * The caller supplies an authenticated session; this script never mints or
 * creates a session, only issues GET requests, and never prints the session,
 * keys or scene contents. Only production, the preview Worker and localhost are
 * accepted as BASE so the cookie is never sent to an arbitrary host.
 *
 * Usage:
 *   BASE=https://board.mairapvipproforsure.id.vn \
 *   CRAB_SESSION_FILE=~/crab-board/.backup-session \
 *     node scripts/backup-boards.mjs [--boards dsa,other] [--out ~/crab-board/backup-YYYY-MM-DD]
 *
 * CRAB_SESSION may hold the cookie value directly instead of a file. It may be
 * either `crab_session=<value>` or just `<value>`; the lead mints it by hand.
 */
import { createHash } from "node:crypto";
import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

const PROD_HOST = "board.mairapvipproforsure.id.vn";
const ALLOWED_HOST_RE = /^(board\.mairapvipproforsure\.id\.vn|crab-board-preview\.traipupgmobile\.workers\.dev|127\.0\.0\.1|localhost)$/i;
const LOCAL_HOST_RE = /^(127\.0\.0\.1|localhost)$/i;
const NAME_RE = /^[a-z0-9][a-z0-9_-]{0,31}$/;
const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");

let sessionValue = "";

function sanitize(text) {
  let out = String(text == null ? "" : text);
  if (sessionValue) out = out.split(sessionValue).join("[redacted]");
  return out;
}

function usage() {
  console.error(
    "usage: BASE=https://board.mairapvipproforsure.id.vn CRAB_SESSION_FILE=<file> node scripts/backup-boards.mjs [--boards a,b] [--out <dir>]",
  );
}

function parseArgs(argv) {
  const out = { boards: null, out: "" };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "-h" || arg === "--help") {
      usage();
      process.exit(0);
    } else if (arg === "--boards" || arg === "--out") {
      const value = argv[i + 1];
      if (value === undefined) throw new Error(`${arg} needs a value`);
      i += 1;
      if (arg === "--boards") out.boards = value;
      else out.out = value;
    } else if (arg.startsWith("--boards=")) {
      out.boards = arg.slice("--boards=".length);
    } else if (arg.startsWith("--out=")) {
      out.out = arg.slice("--out=".length);
    } else {
      throw new Error(`unknown argument ${arg}`);
    }
  }
  return out;
}

function parseBase(raw) {
  const value = String(raw || "").trim().replace(/\/+$/, "");
  if (!value) throw new Error("BASE must be set");
  let url;
  try {
    url = new URL(value);
  } catch {
    throw new Error("BASE is not a valid URL");
  }
  const host = url.hostname.toLowerCase();
  if (url.protocol !== "https:" && !(url.protocol === "http:" && LOCAL_HOST_RE.test(host))) {
    throw new Error("BASE must use https (http is only allowed for localhost)");
  }
  if (!ALLOWED_HOST_RE.test(host)) {
    throw new Error(`refusing to send an authenticated session to unrecognised host ${host}`);
  }
  if (url.username || url.password || url.search || url.hash || (url.pathname && url.pathname !== "/")) {
    throw new Error("BASE must be a bare origin (no path, query or credentials)");
  }
  return url.origin;
}

function readSession() {
  let raw = process.env.CRAB_SESSION || "";
  const file = (process.env.CRAB_SESSION_FILE || "").trim();
  if (!raw && file) {
    const expanded = file.startsWith("~/") ? join(homedir(), file.slice(2)) : file;
    if (!existsSync(expanded)) throw new Error("CRAB_SESSION_FILE does not exist");
    raw = readFileSync(expanded, "utf8");
  }
  raw = raw.trim();
  if (!raw) {
    throw new Error(
      "CRAB_SESSION or CRAB_SESSION_FILE is required (authenticated crab_session value); this tool never creates sessions",
    );
  }
  if (raw.toLowerCase().startsWith("crab_session=")) raw = raw.slice("crab_session=".length).trim();
  if (!raw || !/^[A-Za-z0-9._~-]+$/.test(raw)) {
    throw new Error("CRAB_SESSION is not a crab_session cookie value");
  }
  return raw;
}

function parseBoardList(raw) {
  const names = String(raw || "")
    .split(",")
    .map((part) => part.trim().toLowerCase())
    .filter(Boolean);
  if (!names.length) throw new Error("--boards is empty");
  for (const name of names) {
    if (!NAME_RE.test(name)) throw new Error(`invalid board id in --boards: ${name}`);
  }
  return [...new Set(names)];
}

async function getJson(base, pathname) {
  const url = new URL(pathname, base);
  if (url.origin !== base) throw new Error("refusing request outside BASE");
  let res;
  try {
    res = await fetch(url, {
      method: "GET",
      headers: {
        Cookie: "crab_session=" + sessionValue,
        Accept: "application/json",
        "User-Agent": "crab-board-backup/1 (read-only)",
      },
      redirect: "manual",
    });
  } catch (err) {
    const name = err instanceof Error ? err.name : "network error";
    throw new Error(`GET ${url.pathname} failed (${name})`);
  }
  if (res.status === 401 || res.status === 403) {
    throw new Error(`GET ${url.pathname} returned ${res.status}: the provided session is missing, expired or not allowed`);
  }
  if (!res.ok) throw new Error(`GET ${url.pathname} returned ${res.status}`);
  const type = (res.headers.get("content-type") || "").toLowerCase();
  if (!type.includes("application/json")) throw new Error(`GET ${url.pathname} did not return JSON`);
  try {
    return await res.json();
  } catch {
    throw new Error(`GET ${url.pathname} returned invalid JSON`);
  }
}

function prepareOutDir(rawOut) {
  let out = (rawOut || "").trim();
  if (!out) {
    const date = new Date().toISOString().slice(0, 10);
    out = join(homedir(), "crab-board", `backup-${date}`);
  }
  if (out === "~") out = homedir();
  else if (out.startsWith("~/")) out = join(homedir(), out.slice(2));
  const abs = resolve(out);
  if (abs === REPO_ROOT || abs.startsWith(REPO_ROOT + sep)) {
    throw new Error("refusing to write a backup inside the repository; choose a path like ~/crab-board/backup-<date>");
  }
  let stat = null;
  try {
    stat = lstatSync(abs);
  } catch (err) {
    if (err && err.code !== "ENOENT") throw err;
  }
  if (stat) {
    if (stat.isSymbolicLink() || !stat.isDirectory()) {
      throw new Error(`backup output path exists and is not a real directory: ${abs}`);
    }
    chmodSync(abs, 0o700);
  } else {
    mkdirSync(abs, { recursive: true, mode: 0o700 });
    chmodSync(abs, 0o700);
  }
  return abs;
}

function writePrivateJson(file, data) {
  const text = JSON.stringify(data, null, 2) + "\n";
  try {
    writeFileSync(file, text, { encoding: "utf8", mode: 0o600, flag: "wx" });
  } catch (err) {
    if (err && err.code === "EEXIST") {
      throw new Error(`refusing to overwrite existing backup file ${file}; choose a new --out directory`);
    }
    throw err;
  }
  chmodSync(file, 0o600);
  return text;
}

async function main() {
  // Everything written (directories and files) is owner-only from the start.
  process.umask(0o077);
  const args = parseArgs(process.argv.slice(2));
  const base = parseBase(process.env.BASE || "https://" + PROD_HOST);
  sessionValue = readSession();
  const explicitBoards = args.boards !== null ? parseBoardList(args.boards) : null;

  // Phase 1: read everything with GET requests before touching the filesystem.
  const registry = await getJson(base, "/api/me");
  if (!registry || typeof registry !== "object" || !registry.user) {
    throw new Error("/api/me did not return a signed-in user; provide a valid session");
  }
  const fromMe = Array.isArray(registry.boards) ? registry.boards.map((b) => (b && typeof b.name === "string" ? b.name : "")) : [];
  for (const name of fromMe) {
    if (name && !NAME_RE.test(name)) throw new Error("invalid board id in /api/me response");
  }
  const names = [...new Set(explicitBoards !== null ? explicitBoards : fromMe.filter(Boolean))];

  const scenes = [];
  for (const name of names) {
    const scene = await getJson(base, `/api/scene?board=${encodeURIComponent(name)}`);
    if (!scene || typeof scene !== "object" || !Array.isArray(scene.elements)) {
      throw new Error(`scene for board ${name} is not a valid scene JSON object`);
    }
    scenes.push({ name, scene });
  }

  // Phase 2: write private files.
  const outDir = prepareOutDir(args.out);
  writePrivateJson(join(outDir, "registry.json"), registry);
  const boardsDir = join(outDir, "boards");
  mkdirSync(boardsDir, { recursive: true, mode: 0o700 });
  chmodSync(boardsDir, 0o700);

  const manifest = {
    createdAt: new Date().toISOString(),
    host: new URL(base).host,
    readOnly: true,
    boards: [],
  };
  let totalElements = 0;
  for (const { name, scene } of scenes) {
    const boardDir = join(boardsDir, name);
    mkdirSync(boardDir, { mode: 0o700 });
    chmodSync(boardDir, 0o700);
    const text = writePrivateJson(join(boardDir, "scene.json"), scene);
    const count = scene.elements.length;
    const filesCount = scene.files && typeof scene.files === "object" ? Object.keys(scene.files).length : 0;
    totalElements += count;
    manifest.boards.push({
      name,
      rev: typeof scene.rev === "string" ? scene.rev : null,
      elements: count,
      files: filesCount,
      sha256: createHash("sha256").update(text).digest("hex"),
    });
    console.log(`board ${name}: rev=${typeof scene.rev === "string" ? scene.rev : "?"} elements=${count} files=${filesCount}`);
  }
  writePrivateJson(join(outDir, "manifest.json"), manifest);
  console.log(
    `backup written to ${outDir}: ${manifest.boards.length} board(s), ${totalElements} element(s); directory mode 700, files mode 600`,
  );
}

main().catch((err) => {
  console.error("error: " + sanitize(err instanceof Error ? err.message : err));
  process.exit(1);
});
