import type { BoardSummary } from "../../shared/api";

export type BoardTab = "all" | "owned" | "shared";

/** Newest first, then filtered by tab and by a case-insensitive match on title or id. */
export function visibleBoards(boards: readonly BoardSummary[], tab: BoardTab, query: string, hidden: ReadonlySet<string> = new Set()): BoardSummary[] {
  const q = query.trim().toLowerCase();
  return boards
    .filter((b) => !hidden.has(b.name))
    .filter((b) => (tab === "owned" ? b.role === "owner" : tab === "shared" ? b.role !== "owner" : true))
    .filter((b) => !q || (b.title || "").toLowerCase().includes(q) || b.name.includes(q))
    .sort((a, b) => (b.lastEditedAt ?? b.updatedAt ?? 0) - (a.lastEditedAt ?? a.updatedAt ?? 0));
}

export const atCap = (owned: number | undefined, cap: number | undefined): boolean =>
  typeof owned === "number" && typeof cap === "number" && Number.isFinite(cap) && cap > 0 && owned >= cap;
