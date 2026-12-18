import sequences from "./fixtures/merge-sequences.json";
import { describe, expect, it } from "vitest";
import fixture from "./fixtures/merge-cases.json";
import { CursorLimiter } from "../../worker/room/presence";
import { mergePatch, normalizeEl } from "../../worker/room/merge";
import { isSafeSvg, svgRejection } from "../../worker/room/files";
import { shouldSnapshotNow, SNAPSHOT_INTERVAL_MS } from "../../worker/room/history";

describe("element merge rules", () => {
  const cases = fixture as Record<
    string,
    {
      stored: Record<string, { version: number; versionNonce: number; isDeleted?: boolean }>;
      incoming: Array<Record<string, unknown>>;
      expectedWinners: Array<Record<string, unknown>>;
    }
  >;

  for (const [name, testCase] of Object.entries(cases)) {
    it(`matches the fixture case: ${name}`, () => {
      const winners = mergePatch(testCase.stored, testCase.incoming);
      expect(winners).toEqual(testCase.expectedWinners);
    });
  }

  it("ignores malformed elements and equal version/nonce duplicates", () => {
    expect(normalizeEl(null)).toBeNull();
    expect(normalizeEl({ version: 1 })).toBeNull();
    const stored = { a: { version: 2, versionNonce: 7 } };
    expect(mergePatch(stored, [{ id: "a", version: 2, versionNonce: 7 }])).toEqual([]);
    expect(
      mergePatch(stored, [
        { id: "a", version: 2, versionNonce: 8 },
        { id: "a", version: 2, versionNonce: 6, from: "second" },
        { id: "", version: 1, versionNonce: 1 },
      ]),
    ).toEqual([{ id: "a", version: 2, versionNonce: 6, from: "second" }]);
  });

  it("keeps the first order of a winning id while accepting a later better winner", () => {
    const winners = mergePatch({}, [
      { id: "a", version: 1, versionNonce: 10, from: "first" },
      { id: "b", version: 1, versionNonce: 10 },
      { id: "a", version: 2, versionNonce: 20, from: "better" },
    ]);
    expect(winners.map((el) => el.id)).toEqual(["a", "b"]);
    expect(winners[0]).toMatchObject({ from: "better", version: 2 });
  });
});

describe("presence helpers", () => {
  it("limits each peer id to 25 cursor messages in a rolling one-second window", () => {
    const limiter = new CursorLimiter(25);
    const start = 1_700_000_000_000;
    for (let i = 0; i < 25; i++) expect(limiter.allow("peer-a", start + 10)).toBe(true);
    expect(limiter.allow("peer-a", start + 999)).toBe(false);
    expect(limiter.allow("peer-b", start + 999)).toBe(true);
    expect(limiter.allow("peer-a", start + 1000)).toBe(false);
    expect(limiter.allow("peer-a", start + 1010)).toBe(true);
    limiter.remove("peer-a");
    expect(limiter.allow("peer-a", start + 1000)).toBe(false);
    expect(limiter.allow("peer-a", start + 1010)).toBe(true);
  });
});

describe("thumbnail sanitizer and snapshot timing", () => {
  it("accepts safe SVG and rejects each forbidden pattern case-insensitively", () => {
    const safe = '<svg xmlns="http://www.w3.org/2000/svg"><rect width="10" height="10" fill="red"/></svg>';
    expect(isSafeSvg(safe)).toBe(true);
    expect(svgRejection(safe)).toBeNull();
    for (const bad of [
      "<svg><script>alert(1)</script></svg>",
      "<svg><SCRIPT>alert(1)</SCRIPT></svg>",
      '<svg onload="alert(1)"></svg>',
      '<svg ONCLICK = "alert(1)"></svg>',
      '<svg><a href="javascript:alert(1)">x</a></svg>',
      "<svg><foreignObject></foreignObject></svg>",
    ]) {
      expect(isSafeSvg(bad)).toBe(false);
      expect(svgRejection(bad)).not.toBeNull();
    }
  });

  it("snapshots immediately with no previous snapshot or after more than 5 minutes", () => {
    expect(shouldSnapshotNow(1000, 0)).toBe(true);
    expect(shouldSnapshotNow(1000 + SNAPSHOT_INTERVAL_MS, 1000)).toBe(false);
    expect(shouldSnapshotNow(1000 + SNAPSHOT_INTERVAL_MS + 1, 1000)).toBe(true);
  });
});

describe("multi-step collaboration", () => {
  for (const scenario of sequences.cases) {
    it(scenario.name, () => {
      const state = new Map<string, { version: number; versionNonce: number }>();
      for (const el of scenario.initial) state.set(el.id, el);
      for (const step of scenario.steps) {
        const winners = mergePatch(state, step.incoming);
        expect(winners.map(el => el.id)).toEqual(step.winners);
        for (const el of winners) state.set(el.id, el);
        for (const expected of step.expected) expect(state.get(expected.id)).toMatchObject(expected);
      }
    });
  }
});
