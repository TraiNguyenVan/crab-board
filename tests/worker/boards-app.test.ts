import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { BoardSummary } from "../../shared/api";
import { DelayedActions } from "../../app/boards/delayed";
import { atCap, visibleBoards } from "../../app/boards/filter";
import { NAME_RE, idProblem, slugify } from "../../app/boards/slug";
import { shortName, timeAgo } from "../../app/boards/time";

describe("slugify", () => {
  it("turns a title into a valid board id", () => {
    expect(slugify("My Plan")).toBe("my-plan");
    expect(slugify("  Café  Ünïcode!! ")).toBe("cafe-unicode");
    expect(slugify("___weird___")).toBe("weird");
    expect(slugify("A/B  test #3")).toBe("a-b-test-3");
    expect(slugify("")).toBe("");
    expect(slugify("日本語")).toBe("");
  });

  it("never exceeds 32 characters or ends in a separator, and always matches the server rule", () => {
    const id = slugify("This is a really long board title that keeps going and going");
    expect(id.length).toBeLessThanOrEqual(32);
    expect(id.endsWith("-")).toBe(false);
    expect(NAME_RE.test(id)).toBe(true);
    for (const t of ["x", "Hello World", "2024 Roadmap", "a_b c"]) expect(NAME_RE.test(slugify(t))).toBe(true);
  });
});

describe("idProblem", () => {
  it("applies the server's board id rule and spots duplicates", () => {
    expect(idProblem("")).toMatch(/Enter/);
    expect(idProblem("My Plan")).toMatch(/a–z/);
    expect(idProblem("-lead")).toMatch(/a–z/);
    expect(idProblem("x".repeat(33))).toMatch(/a–z/);
    expect(idProblem("my-plan_2")).toBeNull();
    expect(idProblem("my-plan", ["my-plan"])).toMatch(/already/);
    expect(idProblem("other", ["my-plan"])).toBeNull();
  });
});

describe("timeAgo / shortName", () => {
  const now = Date.UTC(2026, 0, 10, 12, 0, 0);
  it("says it the way the cards do", () => {
    expect(timeAgo(now - 10_000, now)).toBe("just now");
    expect(timeAgo(now - 2 * 60_000, now)).toBe("2 min ago");
    expect(timeAgo(now - 3 * 3600_000, now)).toBe("3 h ago");
    expect(timeAgo(now - 30 * 3600_000, now)).toBe("yesterday");
    expect(timeAgo(now - 5 * 86400_000, now)).toBe("5 d ago");
    expect(timeAgo(now + 5000, now)).toBe("just now");
  });
  it("shortens people to a first name or the email's local part", () => {
    expect(shortName("minh@example.com", "Minh Tran")).toBe("Minh");
    expect(shortName("minh@example.com", "")).toBe("minh");
    expect(shortName("minh@example.com")).toBe("minh");
  });
});

describe("visibleBoards / atCap", () => {
  const b = (name: string, role: BoardSummary["role"], updatedAt: number, title = name): BoardSummary => ({ name, title, role, updatedAt });
  const boards = [b("alpha", "owner", 1, "Alpha Plan"), b("beta", "editor", 3, "Beta"), b("gamma", "viewer", 2, "Gamma Notes")];

  it("sorts newest first and filters by tab", () => {
    expect(visibleBoards(boards, "all", "").map((x) => x.name)).toEqual(["beta", "gamma", "alpha"]);
    expect(visibleBoards(boards, "owned", "").map((x) => x.name)).toEqual(["alpha"]);
    expect(visibleBoards(boards, "shared", "").map((x) => x.name)).toEqual(["beta", "gamma"]);
  });

  it("searches title and id, ignoring case and padding", () => {
    expect(visibleBoards(boards, "all", "  PLAN ").map((x) => x.name)).toEqual(["alpha"]);
    expect(visibleBoards(boards, "all", "gam").map((x) => x.name)).toEqual(["gamma"]);
    expect(visibleBoards(boards, "shared", "alpha")).toEqual([]);
  });

  it("hides boards whose leave is pending", () => {
    expect(visibleBoards(boards, "all", "", new Set(["beta"])).map((x) => x.name)).toEqual(["gamma", "alpha"]);
  });

  it("knows when the board cap is reached", () => {
    expect(atCap(5, 5)).toBe(true);
    expect(atCap(4, 5)).toBe(false);
    expect(atCap(undefined, 5)).toBe(false);
    expect(atCap(0, 0)).toBe(false);
  });
});

describe("DelayedActions (undo leave)", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it("runs the request only after the delay", () => {
    const run = vi.fn();
    const d = new DelayedActions(7000);
    d.schedule("a", run);
    vi.advanceTimersByTime(6999);
    expect(run).not.toHaveBeenCalled();
    expect(d.has("a")).toBe(true);
    vi.advanceTimersByTime(1);
    expect(run).toHaveBeenCalledTimes(1);
    expect(d.has("a")).toBe(false);
  });

  it("Undo cancels it so the request is never sent", () => {
    const run = vi.fn();
    const d = new DelayedActions(7000);
    d.schedule("a", run);
    expect(d.cancel("a")).toBe(true);
    vi.advanceTimersByTime(20_000);
    expect(run).not.toHaveBeenCalled();
    expect(d.cancel("a")).toBe(false); // too late / unknown: Undo is a no-op
  });

  it("flush (page hide) sends everything pending exactly once", () => {
    const a = vi.fn();
    const b = vi.fn();
    const d = new DelayedActions(7000);
    d.schedule("a", a);
    d.schedule("b", b);
    d.flush();
    expect(a).toHaveBeenCalledTimes(1);
    expect(b).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(20_000);
    expect(a).toHaveBeenCalledTimes(1);
    d.flush();
    expect(b).toHaveBeenCalledTimes(1);
  });

  it("rescheduling a key replaces the earlier request", () => {
    const first = vi.fn();
    const second = vi.fn();
    const d = new DelayedActions(1000);
    d.schedule("a", first);
    vi.advanceTimersByTime(500);
    d.schedule("a", second);
    vi.advanceTimersByTime(1000);
    expect(first).not.toHaveBeenCalled();
    expect(second).toHaveBeenCalledTimes(1);
  });
});
