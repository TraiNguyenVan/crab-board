import { describe, expect, it } from "vitest";
import { buildCommands, boardUrl, loadRecent, pushRecent, type CommandContext } from "../../app/ui/board/palette/commands";
import { fuzzyFilter, fuzzyMatch } from "../../app/ui/board/palette/fuzzy";
import { snapshotLabel } from "../../app/ui/board/history/label";

const boards = [
  { name: "roadmap", title: "Product roadmap", role: "owner" as const, updatedAt: 1 },
  { name: "retro", title: "Sprint retro", role: "viewer" as const, updatedAt: 2 },
  { name: "here", title: "Current", role: "editor" as const, updatedAt: 3 },
];
const ctx = (over: Partial<CommandContext> = {}): CommandContext => ({ board: "here", canShare: true, signedIn: true, theme: "light", boards, ...over });
const ids = (c: CommandContext) => buildCommands(c).map((x) => x.id);

describe("fuzzy", () => {
  it("matches subsequences case-insensitively and rejects non-matches", () => {
    expect(fuzzyMatch("OVH", "Open version history")).not.toBeNull();
    expect(fuzzyMatch("zzz", "Open version history")).toBeNull();
    expect(fuzzyMatch("", "anything")).toEqual({ score: 0, indices: [] });
  });
  it("ranks substring and word-start matches above scattered ones", () => {
    const items = [{ label: "Copy viewer link" }, { label: "Invite people" }, { label: "Open version history" }];
    expect(fuzzyFilter("hist", items)[0]!.item.label).toBe("Open version history");
    expect(fuzzyFilter("cvl", items)[0]!.item.label).toBe("Copy viewer link");
  });
  it("searches keywords and keeps order for an empty query", () => {
    const items = [{ label: "Invite people", keywords: ["share"] }, { label: "Other" }];
    expect(fuzzyFilter("share", items).map((r) => r.item.label)).toEqual(["Invite people"]);
    expect(fuzzyFilter("", items).map((r) => r.item.label)).toEqual(["Invite people", "Other"]);
  });
  it("returns highlight indices", () => {
    expect(fuzzyMatch("his", "Open version history")!.indices.length).toBe(3);
  });
});

describe("commands and permissions", () => {
  it("offers invite and viewer link only to people who can share", () => {
    expect(ids(ctx())).toEqual(expect.arrayContaining(["invite", "copy-viewer-link", "history"]));
    const noShare = ids(ctx({ canShare: false }));
    expect(noShare).not.toContain("invite");
    expect(noShare).not.toContain("copy-viewer-link");
    expect(noShare).toContain("history");
  });
  it("lists other boards from /api/me and skips the current one", () => {
    const list = ids(ctx());
    expect(list).toContain("board:roadmap");
    expect(list).toContain("board:retro");
    expect(list).not.toContain("board:here");
  });
  it("has no board entries when signed out", () => {
    expect(ids(ctx({ signedIn: false, boards: [] })).some((i) => i.startsWith("board:"))).toBe(false);
  });
  it("labels the theme toggle for the opposite theme", () => {
    expect(buildCommands(ctx({ theme: "dark" })).find((c) => c.id === "toggle-theme")!.label).toMatch(/light/);
  });
  it("encodes board urls", () => {
    expect(boardUrl("a b&c")).toBe("/?board=a%20b%26c");
  });
});

describe("recent commands", () => {
  it("keeps the newest five without duplicates and survives bad storage", () => {
    const mem = new Map<string, string>();
    const store = { getItem: (k: string) => mem.get(k) ?? null, setItem: (k: string, v: string) => void mem.set(k, v) };
    for (const id of ["history", "invite", "boards", "toggle-theme", "copy-viewer-link", "history"] as const) pushRecent(store, id);
    expect(loadRecent(store)).toEqual(["history", "copy-viewer-link", "toggle-theme", "boards", "invite"]);
    expect(loadRecent({ getItem: () => "{not json" })).toEqual([]);
    expect(loadRecent(undefined)).toEqual([]);
  });
});

describe("history labels", () => {
  it("says Today for same-day snapshots", () => {
    expect(snapshotLabel({ at: Date.now() })).toMatch(/^Today, /);
  });
});
