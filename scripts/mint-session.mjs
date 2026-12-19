#!/usr/bin/env node
/**
 * Mint a short-lived session cookie for a test email using the preview
 * SESSION_SECRET in $CRAB_SECRETS_DIR/.keys.preview.
 *
 * Preview-only: refuses to run unless BASE is the preview Worker origin
 * (https://crab-board-preview.traipupgmobile.workers.dev). It never prints the
 * secret and only writes the resulting cookie to stdout.
 *
 * Usage:
 *   BASE=https://crab-board-preview.traipupgmobile.workers.dev \
 *     node scripts/mint-session.mjs --email preview-e2e-owner@example.test [--minutes 30] [--raw]
 */
import { createHash, createHmac } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

const PROD_HOST = "board.mairapvipproforsure.id.vn";
const PREVIEW_HOST_RE = /^crab-board-preview\.traipupgmobile\.workers\.dev$/i;
const EMAIL_RE = /^[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}$/i;
const MAX_MINUTES = 24 * 60;

function fail(message, code = 2) {
  console.error("error: " + message);
  process.exit(code);
}

function usage() {
  console.error("usage: BASE=https://crab-board-preview.traipupgmobile.workers.dev node scripts/mint-session.mjs --email <test@example.test> [--minutes N] [--raw]");
}

function parseArgs(argv) {
  const out = { email: "", minutes: 30, raw: false };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "-h" || arg === "--help") {
      usage();
      process.exit(0);
    } else if (arg === "--raw") {
      out.raw = true;
    } else if (arg === "--email" || arg === "--minutes") {
      const value = argv[i + 1];
      if (value === undefined) fail(`${arg} needs a value`);
      i += 1;
      if (arg === "--email") out.email = value;
      else out.minutes = Number(value);
    } else if (arg.startsWith("--email=")) {
      out.email = arg.slice("--email=".length);
    } else if (arg.startsWith("--minutes=")) {
      out.minutes = Number(arg.slice("--minutes=".length));
    } else {
      fail(`unknown argument ${arg}`);
    }
  }
  return out;
}

function assertPreviewBase(raw) {
  const value = String(raw || "").trim().replace(/\/+$/, "");
  if (!value) fail("BASE must be set to the preview Worker URL");
  let url;
  try {
    url = new URL(value);
  } catch {
    fail("BASE is not a valid URL");
  }
  if (url.port || url.protocol !== "https:") fail("BASE must use https");
  if (url.hostname.toLowerCase() === PROD_HOST) fail("refusing to mint a session for production");
  if (!PREVIEW_HOST_RE.test(url.hostname)) fail(`refusing to mint a session for non-preview host ${url.hostname}`);
  if (url.username || url.password || url.search || url.hash || (url.pathname && url.pathname !== "/")) {
    fail("BASE must be a bare preview origin");
  }
  return url.origin;
}

const args = parseArgs(process.argv.slice(2));
if (!args.email) {
  usage();
  fail("--email is required");
}
if (!EMAIL_RE.test(args.email)) fail("--email is not a valid test email address");
if (!Number.isFinite(args.minutes) || args.minutes <= 0 || args.minutes > MAX_MINUTES) {
  fail(`--minutes must be between 1 and ${MAX_MINUTES}`);
}

assertPreviewBase(process.env.BASE);

const secretsDir = (process.env.CRAB_SECRETS_DIR || "").trim() || join(homedir(), "crab-board");
const keysFile = join(secretsDir, ".keys.preview");
if (!existsSync(keysFile)) fail(`missing preview keys file ${keysFile} (set CRAB_SECRETS_DIR)`);

const keys = {};
for (const line of readFileSync(keysFile, "utf8").split(/\r?\n/)) {
  const match = /^\s*([A-Z_]+)\s*=\s*(.*?)\s*$/.exec(line);
  if (match) keys[match[1]] = match[2].replace(/^['"]|['"]$/g, "");
}
if (!keys.SESSION_SECRET) fail("preview keys file is missing SESSION_SECRET");

const email = args.email.toLowerCase();
const now = Math.floor(Date.now() / 1000);
const payload = {
  sub: "preview-mint-" + createHash("sha256").update(email).digest("hex").slice(0, 16),
  email,
  name: "Preview E2E",
  picture: "",
  exp: now + Math.round(args.minutes * 60),
};
const body = Buffer.from(JSON.stringify(payload)).toString("base64url");
const signature = createHmac("sha256", keys.SESSION_SECRET).update(body).digest("base64url");
const token = `${body}.${signature}`;

console.error("warning: preview-only session cookie; do not commit, log or share it");
process.stdout.write(args.raw ? token + "\n" : `crab_session=${token}\n`);
