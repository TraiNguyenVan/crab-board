/**
 * Presence helpers: public peer identities, cursor validation and per-socket
 * cursor rate limiting. Emails are used only to hash a stable colour; they are
 * never placed in a Peer or sent over the v2 protocol.
 */
import type { CursorTool, Level, Peer } from "../../shared/protocol";

/** Same palette and hash as app/ui/Avatar.tsx and the old crab-ui.js. */
export const PEER_PALETTE = [
  "#6965db",
  "#e03131",
  "#2f9e44",
  "#1971c2",
  "#f08c00",
  "#9c36b5",
  "#0c8599",
  "#d6336c",
];

export function colorForEmail(email: string | null | undefined): string {
  let h = 0;
  for (const ch of String(email || "?")) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  return PEER_PALETTE[h % PEER_PALETTE.length]!;
}

export function randomColor(): string {
  return PEER_PALETTE[Math.floor(Math.random() * PEER_PALETTE.length)]!;
}

/** A public display name that can never be a raw email address. */
export function publicName(rawName: string | null | undefined, email: string | null | undefined, guest: boolean): string {
  if (guest) return "Guest";
  const name = String(rawName || "").trim();
  const emailRaw = String(email || "").trim();
  const emailL = emailRaw.toLowerCase();
  if (name && name.toLowerCase() !== emailL && !name.includes("@")) return name.slice(0, 80);
  const local = emailRaw.split("@")[0]?.trim() || "";
  if (local && !local.includes("@")) return local.slice(0, 80);
  return "Member";
}

export interface PeerInput {
  level: Level;
  guest: boolean;
  who: string;
  name?: string | null;
  picture?: string | null;
}

export function makePeer(input: PeerInput): Peer {
  const who = String(input.who || "").trim();
  const email = who.toLowerCase();
  const guest = !!input.guest;
  const peer: Peer = {
    id: crypto.randomUUID(),
    name: publicName(input.name, who, guest),
    color: guest ? randomColor() : colorForEmail(who || email),
    level: input.level,
    guest,
  };
  const picture = String(input.picture || "").trim();
  if (!guest && picture) peer.picture = picture;
  return peer;
}

export interface CursorPayload {
  x: number;
  y: number;
  tool: CursorTool;
  sel?: string[];
}

/** Validate an untrusted C2S cursor message; returns null if malformed. */
export function parseCursor(raw: Record<string, unknown>): CursorPayload | null {
  const x = raw.x;
  const y = raw.y;
  const tool = raw.tool;
  if (typeof x !== "number" || !Number.isFinite(x)) return null;
  if (typeof y !== "number" || !Number.isFinite(y)) return null;
  if (tool !== "pointer" && tool !== "laser") return null;
  const out: CursorPayload = { x, y, tool };
  if (Array.isArray(raw.sel)) {
    const sel = raw.sel.filter((v): v is string => typeof v === "string").slice(0, 500);
    if (sel.length) out.sel = sel;
  }
  return out;
}

/** Fixed one-second window limiter per peer id (25 messages per second). */
export class CursorLimiter {
  private readonly limit: number;
  private readonly windows = new Map<string, { start: number; count: number }>();

  constructor(limit = 25) {
    this.limit = limit;
  }

  allow(id: string, now: number): boolean {
    const start = Math.floor(now / 1000) * 1000;
    const entry = this.windows.get(id);
    if (!entry || entry.start !== start) {
      this.windows.set(id, { start, count: 1 });
      return true;
    }
    if (entry.count >= this.limit) return false;
    entry.count += 1;
    return true;
  }

  remove(id: string): void {
    this.windows.delete(id);
  }

  clear(): void {
    this.windows.clear();
  }
}
