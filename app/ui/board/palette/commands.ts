/**
 * Pure command list for the Ctrl/Cmd+K palette. Permission rules live here so they can be
 * tested without a DOM: sharing needs `canShare`, boards need a signed-in user.
 */
import type { BoardSummary } from "../../../../shared/api";

export type CommandId =
  | "history"
  | "invite"
  | "copy-viewer-link"
  | "boards"
  | "toggle-theme"
  | `board:${string}`;

export interface Command {
  id: CommandId;
  label: string;
  hint?: string;
  group: "Actions" | "Boards";
  icon: "undo" | "share" | "link" | "boards" | "moon" | "sun" | "history";
  keywords: readonly string[];
}

export interface CommandContext {
  board: string;
  canShare: boolean;
  signedIn: boolean;
  theme: "light" | "dark";
  boards: readonly BoardSummary[];
}

export function buildCommands(ctx: CommandContext): Command[] {
  const out: Command[] = [
    { id: "history", label: "Open version history", group: "Actions", icon: "history", keywords: ["timeline", "restore", "versions", "snapshots", "undo"] },
  ];
  if (ctx.canShare) {
    out.push(
      { id: "invite", label: "Invite people", group: "Actions", icon: "share", keywords: ["share", "add", "member", "collaborate", "editor"] },
      { id: "copy-viewer-link", label: "Copy viewer link", group: "Actions", icon: "link", keywords: ["share", "view-only", "readonly", "url", "invite"] },
    );
  }
  out.push({
    id: "toggle-theme",
    label: ctx.theme === "dark" ? "Switch to light mode" : "Switch to dark mode",
    group: "Actions",
    icon: ctx.theme === "dark" ? "sun" : "moon",
    keywords: ["theme", "dark", "light", "appearance"],
  });
  out.push({ id: "boards", label: ctx.signedIn ? "All boards" : "Boards", group: "Boards", icon: "boards", keywords: ["go", "dashboard", "home", "navigate"] });
  for (const b of ctx.boards) {
    if (b.name === ctx.board) continue;
    out.push({
      id: `board:${b.name}`,
      label: `Go to ${b.title || b.name}`,
      hint: b.role,
      group: "Boards",
      icon: "boards",
      keywords: [b.name, "board", "open", "switch"],
    });
  }
  return out;
}

export const boardUrl = (name: string) => `/?board=${encodeURIComponent(name)}`;

interface KV {
  getItem(key: string): string | null;
}

const RECENT_KEY = "crab:palette-recent";
const RECENT_MAX = 5;

/** Recently used command ids, most recent first. Storage is injectable for tests. */
export function loadRecent(store: KV | undefined): CommandId[] {
  try {
    const raw = store?.getItem(RECENT_KEY);
    const arr = raw ? (JSON.parse(raw) as unknown) : [];
    return Array.isArray(arr) ? (arr.filter((x) => typeof x === "string") as CommandId[]).slice(0, RECENT_MAX) : [];
  } catch {
    return [];
  }
}

export function pushRecent(store: KV & { setItem(k: string, v: string): void } | undefined, id: CommandId): CommandId[] {
  const next = [id, ...loadRecent(store).filter((x) => x !== id)].slice(0, RECENT_MAX);
  try {
    store?.setItem(RECENT_KEY, JSON.stringify(next));
  } catch {
    /* private mode: recents are best-effort */
  }
  return next;
}
