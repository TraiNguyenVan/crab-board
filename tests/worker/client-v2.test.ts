import { describe, expect, it } from "vitest";
import {
  CursorThrottle,
  PATCH_DEBOUNCE_MS,
  V2Engine,
  isV2Init,
  mergeInitElements,
  referencedFileIds,
} from "../../app/board/sync-v2";
import { V2Client, type SocketLike } from "../../app/board/v2-client";
import { fitThumbnailSize, readSvgSize, THUMB_MAX_HEIGHT, THUMB_MAX_WIDTH } from "../../app/board/thumbnail";
import { sceneToScreen } from "../../app/board/cursors/math";
import type { C2S, El, FileData, Peer, S2C } from "../../shared/protocol";

/* ------------------------------------------------------------------ helpers */

function el(id: string, version = 1, versionNonce = 10, extra: Partial<El> = {}): El {
  return { id, version, versionNonce, isDeleted: false, ...extra };
}

function peer(id: string, name = id, color = "#6965db", level: "edit" | "view" = "edit"): Peer {
  return { id, name, color, level, guest: true };
}

function v2Init(overrides: Partial<Extract<S2C, { type: "init" }>> = {}): Extract<S2C, { type: "init" }> {
  return {
    type: "init",
    v: 2,
    level: "edit",
    seq: 0,
    elements: [],
    fileIds: [],
    appState: { viewBackgroundColor: "#ffffff" },
    you: peer("you", "Me"),
    peers: [],
    ...overrides,
  };
}

class ManualClock {
  now = 1_700_000_000_000;
  private nextId = 1;
  private timers = new Map<number, { at: number; fn: () => void; interval?: number }>();

  setTimeout = (fn: () => void, ms: number): unknown => {
    const id = this.nextId++;
    this.timers.set(id, { at: this.now + ms, fn });
    return id;
  };

  clearTimeout = (handle: unknown): void => {
    this.timers.delete(handle as number);
  };

  setInterval = (fn: () => void, ms: number): unknown => {
    const id = this.nextId++;
    this.timers.set(id, { at: this.now + ms, fn, interval: ms });
    return id;
  };

  clearInterval = (handle: unknown): void => {
    this.timers.delete(handle as number);
  };

  get pendingTimers(): number {
    return this.timers.size;
  }

  advance(ms: number): void {
    const target = this.now + ms;
    for (;;) {
      let pick: [number, { at: number; fn: () => void; interval?: number }] | null = null;
      for (const entry of this.timers) {
        if (entry[1].at <= target && (!pick || entry[1].at < pick[1].at)) pick = entry;
      }
      if (!pick) break;
      const [id, timer] = pick;
      this.now = timer.at;
      if (timer.interval) {
        timer.at = this.now + timer.interval;
      } else {
        this.timers.delete(id);
      }
      timer.fn();
    }
    this.now = target;
  }
}

class MockSocket implements SocketLike {
  readyState = 0;
  sent: string[] = [];
  closed: { code?: number; reason?: string } | null = null;
  onopen: ((event?: unknown) => void) | null = null;
  onmessage: ((event: { data: unknown }) => void) | null = null;
  onclose: ((event: { code?: number; reason?: string }) => void) | null = null;
  onerror: ((event?: unknown) => void) | null = null;

  send(data: string): void {
    if (this.readyState !== 1) throw new Error("socket not open");
    this.sent.push(data);
  }

  close(code?: number, reason?: string): void {
    this.closed = { code, reason };
    this.readyState = 3;
  }

  open(): void {
    this.readyState = 1;
    this.onopen?.();
  }

  receive(msg: unknown): void {
    this.onmessage?.({ data: typeof msg === "string" ? msg : JSON.stringify(msg) });
  }

  serverClose(code = 1006, reason = ""): void {
    this.readyState = 3;
    this.onclose?.({ code, reason });
  }

  sentJson(): Array<Record<string, unknown>> {
    return this.sent.map((raw) => JSON.parse(raw) as Record<string, unknown>);
  }
}

interface Harness {
  clock: ManualClock;
  sockets: MockSocket[];
  client: V2Client;
  actions: () => Array<{ action: unknown; status: string }>;
  states: Array<{ status: string; readonly: boolean; gone: boolean; lastSavedAt: number | null }>;
  fallbacks: () => number;
  resetActions: () => void;
  lastSocket: () => MockSocket;
}

function makeHarness(opts: {
  view?: boolean;
  offline?: boolean;
  initial?: Extract<S2C, { type: "init" }>;
  v1Init?: Record<string, unknown>;
} = {}): Harness {
  const clock = new ManualClock();
  const sockets: MockSocket[] = [];
  const seenActions: Array<{ action: unknown; status: string }> = [];
  const states: Harness["states"] = [];
  let fallbackCount = 0;

  const client = new V2Client(
    {
      url: "ws://test/api/ws?board=b&v=2",
      createSocket: () => {
        const ws = new MockSocket();
        sockets.push(ws);
        // New sockets open automatically on the next tick for convenience.
        return ws;
      },
      now: () => clock.now,
      setTimeout: clock.setTimeout,
      clearTimeout: clock.clearTimeout,
      setInterval: clock.setInterval,
      clearInterval: clock.clearInterval,
      offline: opts.offline,
    },
    {
      onUpdate: (result) => {
        for (const action of result.actions) {
          seenActions.push({ action, status: result.status });
        }
        states.push({
          status: result.status,
          readonly: result.readonly,
          gone: result.gone,
          lastSavedAt: result.lastSavedAt,
        });
      },
      onFallback: () => {
        fallbackCount += 1;
      },
    },
    { view: !!opts.view },
  );

  const lastSocket = () => {
    const ws = sockets[sockets.length - 1];
    if (!ws) throw new Error("no socket created");
    return ws;
  };

  return {
    clock,
    sockets,
    client,
    actions: () => seenActions,
    states,
    fallbacks: () => fallbackCount,
    resetActions: () => {
      seenActions.length = 0;
    },
    lastSocket,
  };
}

function openInit(h: Harness, init: Extract<S2C, { type: "init" }>): MockSocket {
  const ws = h.lastSocket();
  if (ws.readyState === 0) ws.open();
  ws.receive(init);
  return ws;
}

const tick = (h: Harness) => h.clock.advance(1);

/* ------------------------------------------------------------------ tests */

describe("v2 engine: init, patches and merges", () => {
  it("waits for init, then batches only changed shapes after 120 ms and settles on ack", () => {
    const engine = new V2Engine({ view: false, now: () => 1234 });
    expect(engine.getState().status).toBe("connecting");
    const opened = engine.onOpen();
    expect(opened.status).toBe("connecting");

    const init = engine.onMessage(v2Init({ elements: [el("a", 1, 5)], fileIds: [] }));
    expect(init.status).toBe("live");
    const initAction = init.actions.find((a) => a.type === "init");
    expect(initAction && initAction.type === "init" ? initAction.elements.map((e) => e.id) : []).toEqual(["a"]);
    expect(init.actions).toContainEqual({ type: "cancel-patch" });

    // Selection-only change: same versions, nothing pending.
    const same = engine.localChange([el("a", 1, 5)], {});
    expect(same.actions).not.toContainEqual({ type: "schedule-patch", delay: PATCH_DEBOUNCE_MS });
    expect(engine.debugState().pending).toEqual([]);

    // Two edits before the debounce fires: batched into one patch of changes only.
    const pending1 = engine.localChange([el("a", 1, 5), el("b", 1, 7)], {});
    expect(pending1.status).toBe("saving");
    expect(pending1.actions).toContainEqual({ type: "schedule-patch", delay: 120 });
    const pending2 = engine.localChange([el("a", 2, 9), el("b", 1, 7)], {});
    expect(pending2.actions).toContainEqual({ type: "schedule-patch", delay: 120 });
    expect(engine.debugState().pending.sort()).toEqual(["a", "b"]);

    const sent: C2S[] = [];
    const flushed = engine.flush((msg) => {
      sent.push(msg);
      return true;
    });
    expect(sent).toHaveLength(1);
    expect(sent[0].type).toBe("patch");
    if (sent[0].type === "patch") {
      expect(sent[0].elements.map((e) => [e.id, e.version])).toEqual([
        ["b", 1],
        ["a", 2],
      ]);
    }
    expect(flushed.status).toBe("saving");

    // Server always acks a valid patch, even when no shape won the merge.
    const ack = engine.onMessage({ type: "ack", seq: 1 });
    expect(ack.status).toBe("saved");
    expect(ack.lastSavedAt).toBe(1234);
    expect(engine.debugState().pending).toEqual([]);
    expect(ack.actions).toContainEqual({ type: "cancel-patch" });
  });

  it("keeps Saved status when the room echoes our own patch after the ack", () => {
    const engine = new V2Engine({ view: false, now: () => 2000 });
    engine.onOpen();
    engine.onMessage(v2Init({ elements: [el("a", 1, 5)] }));
    engine.localChange([el("a", 2, 8)], {});
    engine.flush(() => true);
    expect(engine.onMessage({ type: "ack", seq: 1 }).status).toBe("saved");

    const echoAfterAck = engine.onMessage({ type: "patch", seq: 1, from: "you", elements: [el("a", 2, 8)] });
    expect(echoAfterAck.status).toBe("saved");
    expect(echoAfterAck.lastSavedAt).toBe(2000);

    // Echo arriving before its ack must not look idle either: it stays Saving
    // until the ack lands.
    engine.localChange([el("a", 3, 9)], {});
    engine.flush(() => true);
    expect(engine.getState().status).toBe("saving");
    expect(engine.onMessage({ type: "patch", seq: 2, from: "you", elements: [el("a", 3, 9)] }).status).toBe("saving");
    expect(engine.onMessage({ type: "ack", seq: 2 }).status).toBe("saved");
  });

  it("does not echo remote winners back when Excalidraw fires onChange", () => {
    const engine = new V2Engine({ view: false });
    engine.onOpen();
    engine.onMessage(v2Init({ elements: [el("a", 1, 5)] }));

    const result = engine.onMessage({
      type: "patch",
      seq: 2,
      from: "other",
      elements: [el("a", 2, 6), el("remote", 1, 1)],
    });
    expect(result.actions).toContainEqual({
      type: "apply-patch",
      elements: [el("a", 2, 6), el("remote", 1, 1)],
    });
    expect(result.status).toBe("live");
    expect(engine.debugState().pending).toEqual([]);

    // onChange fires with the reconciled scene; versions match what the
    // server just sent, so nothing is pending or sent.
    const changed = engine.localChange([el("a", 2, 6), el("remote", 1, 1)], {});
    expect(changed.actions).not.toContainEqual({ type: "schedule-patch", delay: 120 });
    expect(engine.debugState().pending).toEqual([]);
    const sent: C2S[] = [];
    engine.flush((msg) => (sent.push(msg), true));
    expect(sent).toEqual([]);
  });

  it("keeps a newer local pending edit when an older remote patch arrives and drops a losing one", () => {
    const engine = new V2Engine({ view: false });
    engine.onOpen();
    engine.onMessage(v2Init({ elements: [el("a", 1, 1), el("b", 1, 1)] }));

    // Local pending versions: a at v2 (beats remote v1), b at v1 (loses to remote v3).
    engine.localChange([el("a", 2, 10), el("b", 1, 1)], {});

    const result = engine.onMessage({
      type: "patch",
      seq: 1,
      from: "peer",
      elements: [el("a", 1, 2), el("b", 3, 3)],
    });
    expect(result.actions.some((a) => a.type === "apply-patch")).toBe(true);
    expect(result.status).toBe("saving");
    expect(engine.debugState().pending).toEqual(["a"]);

    const sent: C2S[] = [];
    engine.flush((msg) => (sent.push(msg), true));
    expect(sent).toHaveLength(1);
    if (sent[0].type === "patch") expect(sent[0].elements.map((e) => [e.id, e.version])).toEqual([["a", 2]]);
  });

  it("keeps pending edits (including edits made offline) across disconnect and merges on re-init", () => {
    const h = makeHarness();
    const ws1 = openInit(h, v2Init({ elements: [el("a", 1, 5)] }));
    expect(h.client.getState().status).toBe("live");

    // Edit b, send it, but lose the socket before the ack.
    h.client.localChange([el("a", 1, 5), el("b", 1, 7)], {});
    h.clock.advance(120);
    const sentBefore = ws1.sentJson().filter((m) => m.type === "patch");
    expect(sentBefore).toHaveLength(1);
    expect(h.client.getState().status).toBe("saving");

    ws1.serverClose(1006);
    expect(h.client.getState().status).toBe("offline");
    expect(h.client.debugState().pending).toEqual(["b"]);

    // Another edit while offline; it must wait, not send.
    h.client.localChange([el("a", 1, 5), el("b", 1, 7), el("c", 1, 1)], {});
    expect(h.client.getState().status).toBe("offline");
    h.clock.advance(100);
    expect(ws1.sentJson().filter((m) => m.type === "patch")).toHaveLength(1);

    // Reconnect after the 500 ms backoff: fresh socket, fresh init.
    h.resetActions();
    h.clock.advance(399);
    expect(h.sockets).toHaveLength(1);
    h.clock.advance(1);
    expect(h.sockets).toHaveLength(2);
    const ws2 = h.sockets[1];
    ws2.open();
    // Local pending edits are NOT flushed before the new init.
    expect(ws2.sentJson()).toEqual([]);
    expect(h.client.getState().status).toBe("saving");

    ws2.receive(
      v2Init({
        seq: 9,
        elements: [el("a", 2, 2), el("remote", 1, 1)],
      }),
    );
    const initEvent = [...h.actions()].reverse().find((a) => (a.action as { type: string }).type === "init");
    const initAction = initEvent?.action as Extract<S2C, { type: "init" }> | undefined;
    expect(initAction).toBeTruthy();
    const scene = (initEvent?.action as { elements: El[] }).elements;
    expect(scene.map((e) => e.id)).toEqual(["a", "remote", "b", "c"]);
    expect(scene.find((e) => e.id === "a")?.version).toBe(2);
    expect(h.client.getState().status).toBe("saving");

    // After the 120 ms batch timer only the local pending shapes go out.
    h.clock.advance(120);
    const patch = ws2.sentJson().find((m) => m.type === "patch") as { elements: El[] } | undefined;
    expect(patch).toBeTruthy();
    expect(patch!.elements.map((e) => e.id)).toEqual(["b", "c"]);

    ws2.receive({ type: "ack", seq: 10 });
    expect(h.client.getState().status).toBe("saved");
    expect(h.client.debugState().pending).toEqual([]);
    h.client.dispose();
  });

  it("drops stale pending edits that lose to a newer server init and does not resend them", () => {
    const engine = new V2Engine({ view: false });
    engine.onOpen();
    engine.onMessage(v2Init({ elements: [el("a", 1, 5)] }));
    engine.localChange([el("a", 1, 5), el("b", 1, 8)], {});
    engine.onClose(1006);
    engine.onOpen();
    const init = engine.onMessage(v2Init({ elements: [el("a", 1, 5), el("b", 3, 1)] }));
    expect(engine.debugState().pending).toEqual([]);
    expect(init.actions).not.toContainEqual({ type: "schedule-patch", delay: 120 });
    const sent: C2S[] = [];
    engine.flush((msg) => (sent.push(msg), true));
    expect(sent).toEqual([]);
  });

  it("preserves local edits made before the first init", () => {
    const engine = new V2Engine({ view: false });
    // onChange fires before the socket opens / init arrives.
    engine.localChange([el("early", 1, 2)], {});
    expect(engine.getState().status).toBe("offline");
    engine.onOpen();
    const init = engine.onMessage(v2Init({ elements: [el("server", 1, 1)] }));
    const action = init.actions.find((a) => a.type === "init") as { elements: El[] } | undefined;
    expect(action?.elements.map((e) => e.id)).toEqual(["server", "early"]);
    expect(init.actions).toContainEqual({ type: "schedule-patch", delay: 120 });
    const sent: C2S[] = [];
    engine.flush((msg) => (sent.push(msg), true));
    expect(sent).toHaveLength(1);
    if (sent[0].type === "patch") expect(sent[0].elements.map((e) => e.id)).toEqual(["early"]);
  });

  it("sends deletions as isDeleted tombstones", () => {
    const engine = new V2Engine({ view: false });
    engine.onOpen();
    engine.onMessage(v2Init({ elements: [el("a", 1, 5)] }));
    engine.localChange([el("a", 2, 6, { isDeleted: true })], {});
    expect(engine.debugState().pending).toEqual(["a"]);
    const sent: C2S[] = [];
    engine.flush((msg) => (sent.push(msg), true));
    expect(sent[0].type).toBe("patch");
    if (sent[0].type === "patch") expect(sent[0].elements[0]).toMatchObject({ id: "a", isDeleted: true });
  });

  it("never sends edits, files or patches in read-only mode", () => {
    const engine = new V2Engine({ view: true });
    expect(engine.getState().status).toBe("readonly");
    engine.onOpen();
    const init = engine.onMessage(
      v2Init({ level: "view", elements: [el("a", 1, 1)], fileIds: ["f1"] }),
    );
    expect(init.readonly).toBe(true);
    expect(init.status).toBe("readonly");
    const changed = engine.localChange([el("a", 2, 2)], { f2: { id: "f2", mimeType: "image/png", dataURL: "data:x", created: 1 } });
    expect(changed.actions).toEqual([]);
    expect(engine.debugState().pending).toEqual([]);
    const sent: C2S[] = [];
    engine.flush((msg) => (sent.push(msg), true));
    expect(sent).toEqual([]);
    // Remote patches still apply for viewers.
    const patch = engine.onMessage({ type: "patch", seq: 1, from: "p", elements: [el("a", 3, 3)] });
    expect(patch.actions.some((a) => a.type === "apply-patch")).toBe(true);
    expect(patch.status).toBe("readonly");
  });

  it("switches to read-only on an error and to gone on deleted/4404", () => {
    const engine = new V2Engine({ view: false });
    engine.onOpen();
    engine.onMessage(v2Init());
    const err = engine.onMessage({ type: "error", error: "read-only" });
    expect(err.readonly).toBe(true);
    expect(err.status).toBe("readonly");

    const deleted = engine.onMessage({ type: "deleted" });
    expect(deleted.gone).toBe(true);
    expect(deleted.actions).toContainEqual({ type: "gone" });

    const closed = engine.onClose(4404);
    expect(closed.gone).toBe(true);
    expect(closed.actions).toContainEqual({ type: "gone" });
    expect(engine.localChange([el("a", 1, 1)], {}).actions).toEqual([]);
  });

  it("handles peer presence, cursors, idle, restored and pong messages", () => {
    const engine = new V2Engine({ view: false });
    engine.onOpen();
    engine.onMessage(v2Init({ peers: [peer("p1", "Ana", "#e03131")] }));
    expect(engine.onMessage({ type: "peer-join", peer: peer("p2", "Bo", "#2f9e44") }).actions).toEqual([
      { type: "peer-join", peer: peer("p2", "Bo", "#2f9e44") },
    ]);
    expect(
      engine.onMessage({ type: "cursor", id: "p1", x: 12, y: -4, tool: "laser", sel: ["a"] }).actions,
    ).toEqual([{ type: "cursor", id: "p1", x: 12, y: -4, tool: "laser", sel: ["a"] }]);
    expect(engine.onMessage({ type: "cursor", id: "p1", x: Number.NaN, y: 1, tool: "pointer" }).actions).toEqual([]);
    expect(engine.onMessage({ type: "idle", id: "p1" }).actions).toEqual([{ type: "idle", id: "p1" }]);
    expect(engine.onMessage({ type: "peer-leave", id: "p2" }).actions).toEqual([{ type: "peer-leave", id: "p2" }]);
    expect(
      engine.onMessage({ type: "restored", seq: 5, snapshotId: 3, by: "Owner" }).actions,
    ).toEqual([{ type: "restored", seq: 5, snapshotId: 3, by: "Owner" }]);
    expect(engine.onMessage({ type: "pong" }).actions).toEqual([]);
    expect(engine.onMessage({ type: "unknown" }).actions).toEqual([]);
  });
});

describe("v2 engine: files", () => {
  const file = (id: string): FileData => ({
    id,
    mimeType: "image/png",
    dataURL: "data:image/png;base64,AA==",
    created: 123,
  });

  it("fetches file ids referenced by incoming shapes and not already available", () => {
    const engine = new V2Engine({ view: false });
    engine.onOpen();
    const init = engine.onMessage(
      v2Init({
        elements: [el("a", 1, 1, { fileId: "f1" }), el("gone", 1, 1, { fileId: "f2", isDeleted: true })],
        fileIds: ["f1", "f2", "unused"],
      }),
    );
    const fetchAction = init.actions.find((a) => a.type === "fetch-files") as
      | { type: "fetch-files"; ids: string[] }
      | undefined;
    expect(fetchAction?.ids).toEqual(["f1", "f2"]);

    engine.markFileFetched("f1", true);
    engine.markFileFetched("f2", true);
    const patch = engine.onMessage({
      type: "patch",
      seq: 1,
      from: "p",
      elements: [el("img", 1, 1, { fileId: "f1" }), el("new", 1, 1, { fileId: "f3" })],
    });
    const fetchPatch = patch.actions.find((a) => a.type === "fetch-files") as
      | { type: "fetch-files"; ids: string[] }
      | undefined;
    expect(fetchPatch?.ids).toEqual(["f3"]);
  });

  it("uploads new local files once, retries after failure and stops after success or a permanent refusal", () => {
    const engine = new V2Engine({ view: false });
    engine.onOpen();
    engine.onMessage(v2Init({ elements: [], fileIds: ["known"] }));

    const localFiles = {
      known: file("known"),
      fresh: file("fresh"),
      doomed: file("doomed"),
    };
    const first = engine.localChange([el("a", 1, 1, { fileId: "fresh" })], localFiles);
    const upload = first.actions.find((a) => a.type === "upload-files") as
      | { type: "upload-files"; files: FileData[] }
      | undefined;
    expect(upload?.files.map((f) => f.id)).toEqual(["fresh", "doomed"]);

    engine.markFilesFailed(["fresh", "doomed"]);
    const retry = engine.localChange([el("a", 2, 2, { fileId: "fresh" })], localFiles);
    const upload2 = retry.actions.find((a) => a.type === "upload-files") as
      | { type: "upload-files"; files: FileData[] }
      | undefined;
    expect(upload2?.files.map((f) => f.id)).toEqual(["fresh", "doomed"]);

    engine.markFilesUploaded(["fresh"]);
    engine.markFilesUnavailable(["doomed"]);
    const after = engine.localChange([el("a", 3, 3, { fileId: "fresh" })], localFiles);
    expect(after.actions.some((a) => a.type === "upload-files")).toBe(false);
  });

  it("returns no fetch for files already present locally", () => {
    const engine = new V2Engine({ view: false });
    engine.onOpen();
    engine.localChange([el("a", 1, 1, { fileId: "local" })], { local: file("local") });
    const init = engine.onMessage(v2Init({ elements: [el("a", 1, 1, { fileId: "local" })], fileIds: [] }));
    expect(init.actions.some((a) => a.type === "fetch-files")).toBe(false);
    const upload = init.actions.find((a) => a.type === "upload-files") as
      | { type: "upload-files"; files: FileData[] }
      | undefined;
    expect(upload?.files.map((f) => f.id)).toEqual(["local"]);
  });

  it("collects referenced file ids from shapes", () => {
    expect(referencedFileIds([el("a", 1, 1, { fileId: "f1" }), el("b", 1, 1), el("c", 1, 1, { fileId: "f1" })])).toEqual([
      "f1",
    ]);
  });
});

describe("v2 client over a mock WebSocket", () => {
  it("opens v2, batches patches on the 120 ms timer, sends cursors/idle and handles acks", () => {
    const h = makeHarness();
    expect(h.sockets).toHaveLength(1);
    const ws = h.lastSocket();
    ws.open();
    ws.receive(v2Init({ elements: [el("a", 1, 5)] }));
    expect(h.client.getState().status).toBe("live");

    h.client.localChange([el("a", 1, 5), el("b", 1, 2)], {});
    expect(h.client.getState().status).toBe("saving");
    h.clock.advance(119);
    expect(ws.sentJson().filter((m) => m.type === "patch")).toHaveLength(0);
    h.clock.advance(1);
    const patches = ws.sentJson().filter((m) => m.type === "patch");
    expect(patches).toHaveLength(1);
    expect((patches[0].elements as El[]).map((e) => e.id)).toEqual(["b"]);

    // Ack clears pending even though no winning patch broadcast came back.
    ws.receive({ type: "ack", seq: 1 });
    expect(h.client.getState().status).toBe("saved");
    expect(h.client.getState().lastSavedAt).toBe(h.clock.now);

    h.client.noteCursor(10, 20, "pointer", ["b"]);
    h.client.noteCursor(30, 40, "laser");
    h.client.noteIdle();
    const sent = ws.sentJson();
    expect(sent.filter((m) => m.type === "cursor")).toEqual([
      { type: "cursor", x: 10, y: 20, tool: "pointer", sel: ["b"] },
      { type: "cursor", x: 30, y: 40, tool: "laser" },
    ]);
    expect(sent.filter((m) => m.type === "idle")).toHaveLength(1);
    h.client.dispose();
  });

  it("handles invalid-patch without false saved state, lost edits or automatic retries", () => {
    const h = makeHarness();
    const ws = openInit(h, v2Init({ elements: [el("server", 1, 1)] }));
    h.client.localChange([el("server", 1, 1), el("big", 1, 1)], {});
    h.clock.advance(120);
    const patches = () => ws.sentJson().filter((m) => m.type === "patch");
    expect(patches()).toHaveLength(1);
    const stateBeforeError = h.states.length;

    ws.receive({ type: "error", error: "invalid-patch" });
    expect(h.client.getState().status).toBe("error");
    expect(h.client.getState().lastSavedAt).toBeNull();
    expect(h.client.debugState().pending).toEqual(["big"]);
    expect(h.client.debugState().inFlight).toEqual([]);
    expect(h.states.slice(stateBeforeError).some((s) => s.status === "saved" || s.status === "live")).toBe(false);

    // No timer-triggered retry of the rejected batch.
    h.clock.advance(2000);
    expect(patches()).toHaveLength(1);
    expect(h.client.getState().status).toBe("error");

    // An unrelated remote patch also must not retry the rejected local edit.
    ws.receive({ type: "patch", seq: 1, from: "peer", elements: [el("remote", 1, 1)] });
    expect(h.client.debugState().pending).toEqual(["big"]);
    expect(h.client.getState().status).toBe("error");
    h.clock.advance(2000);
    expect(patches()).toHaveLength(1);

    // A real new local edit is sent and can be saved normally.
    h.client.localChange([el("server", 1, 1), el("big", 2, 5), el("remote", 1, 1)], {});
    h.clock.advance(120);
    const sent = patches();
    expect(sent).toHaveLength(2);
    expect((sent[1].elements as El[]).map((e) => [e.id, e.version])).toEqual([["big", 2]]);
    ws.receive({ type: "ack", seq: 2 });
    expect(h.client.getState().status).toBe("saved");
    expect(h.client.debugState().pending).toEqual([]);
    h.client.dispose();
  });

  it("does not retry pending edits when a generic invalid-patch has no matching flight", () => {
    const h = makeHarness();
    const ws = openInit(h, v2Init());
    h.client.localChange([el("a", 1, 1)], {});

    // A stale or malformed generic error cannot be matched to an in-flight
    // frame, so keep the edit locally and cancel its pending flush.
    ws.receive({ type: "error", error: "invalid-patch" });
    expect(h.client.getState().status).toBe("error");
    expect(h.client.debugState().pending).toEqual(["a"]);
    expect(h.client.debugState().inFlight).toEqual([]);
    h.clock.advance(2000);
    expect(ws.sentJson().filter((m) => m.type === "patch")).toHaveLength(0);
    h.client.dispose();
  });

  it("recovers valid siblings when invalid-patch lists invalidIds", () => {
    const h = makeHarness();
    const ws = openInit(h, v2Init());
    h.client.localChange([el("good", 1, 2), el("bad", 1, 3)], {});
    h.clock.advance(120);
    const patches = () =>
      ws.sentJson().filter((m) => m.type === "patch") as Array<{ elements: El[] }>;
    expect(patches()).toHaveLength(1);
    expect(patches()[0].elements.map((e) => e.id)).toEqual(["good", "bad"]);

    ws.receive({ type: "error", error: "invalid-patch", invalidIds: ["bad"] });
    expect(h.client.getState().status).toBe("error");
    expect(h.client.getState().lastSavedAt).toBeNull();
    expect(h.client.debugState().pending).toEqual(["good", "bad"]);
    expect(h.client.debugState().inFlight).toEqual([]);

    // Only the valid sibling is resent; the rejected version is not retried.
    h.clock.advance(120);
    expect(patches()).toHaveLength(2);
    expect(patches()[1].elements.map((e) => e.id)).toEqual(["good"]);
    ws.receive({ type: "ack", seq: 1 });
    expect(h.client.debugState().pending).toEqual(["bad"]);
    expect(h.client.getState().status).toBe("error");
    expect(h.client.debugState().sent.good).toEqual({ version: 1, versionNonce: 2 });
    expect(h.client.debugState().sent.bad).toBeUndefined();

    h.clock.advance(2000);
    expect(patches()).toHaveLength(2);
    h.client.dispose();
  });

  it("handles two in-flight batches when a valid one is followed by an invalid one", () => {
    const h = makeHarness();
    const ws = openInit(h, v2Init({ elements: [el("a", 1, 1)] }));
    h.client.localChange([el("a", 2, 2)], {});
    h.clock.advance(120); // valid batch: a v2
    h.client.localChange([el("a", 3, 3)], {});
    h.clock.advance(120); // invalid batch: a v3
    const patches = () => ws.sentJson().filter((m) => m.type === "patch");
    expect(patches()).toHaveLength(2);

    // The invalid later batch errors after the older valid batch is acked.
    ws.receive({ type: "ack", seq: 1 });
    expect(h.client.debugState().inFlight).toHaveLength(1);
    expect(h.client.debugState().inFlight[0]).toEqual([
      { id: "a", version: 3, versionNonce: 3 },
    ]);
    expect(h.client.debugState().sent.a).toEqual({ version: 2, versionNonce: 2 });

    ws.receive({ type: "error", error: "invalid-patch", invalidIds: ["a"] });
    expect(h.client.debugState().inFlight).toEqual([]);
    expect(h.client.debugState().pending).toEqual(["a"]);
    expect(h.client.getState().status).toBe("error");
    expect(h.client.debugState().sent.a).toEqual({ version: 2, versionNonce: 2 });

    h.clock.advance(2000);
    expect(patches()).toHaveLength(2);
    h.client.dispose();
  });

  it("splits an oversized batch into smaller frames after split:true", () => {
    const h = makeHarness();
    const ws = openInit(h, v2Init());
    const all = [el("a", 1, 1), el("b", 1, 2), el("c", 1, 3), el("d", 1, 4)];
    h.client.localChange(all, {});
    h.clock.advance(120);
    const patches = () =>
      ws.sentJson().filter((m) => m.type === "patch") as Array<{ elements: El[] }>;
    expect(patches()).toHaveLength(1);
    expect(patches()[0].elements).toHaveLength(4);

    ws.receive({ type: "error", error: "invalid-patch", split: true });
    expect(h.client.getState().status).toBe("saving");
    expect(h.client.debugState().inFlight).toEqual([]);

    h.clock.advance(120);
    const frames = patches().slice(1);
    expect(frames.length).toBeGreaterThan(1);
    expect(frames.flatMap((f) => f.elements.map((e) => e.id))).toEqual(["a", "b", "c", "d"]);
    expect(frames.every((f) => f.elements.length <= 2)).toBe(true);

    for (let i = 0; i < frames.length; i++) ws.receive({ type: "ack", seq: i + 1 });
    expect(h.client.getState().status).toBe("saved");
    expect(h.client.debugState().pending).toEqual([]);
    expect(h.client.debugState().inFlight).toEqual([]);
    for (const e of all) {
      expect(h.client.debugState().sent[e.id]).toEqual({
        version: e.version,
        versionNonce: e.versionNonce,
      });
    }
    h.client.dispose();
  });

  it("bounds repeated split rejections instead of retrying forever", () => {
    const h = makeHarness();
    const ws = openInit(h, v2Init());
    h.client.localChange([el("a", 1, 1), el("b", 1, 2)], {});
    h.clock.advance(120);
    const patches = () => ws.sentJson().filter((m) => m.type === "patch");
    expect(patches()).toHaveLength(1);

    ws.receive({ type: "error", error: "invalid-patch", split: true });
    h.clock.advance(120);
    expect(patches()).toHaveLength(3); // split into two singleton frames

    ws.receive({ type: "error", error: "invalid-patch", split: true });
    ws.receive({ type: "error", error: "invalid-patch", split: true });
    expect(h.client.debugState().pending).toEqual(["a", "b"]);
    expect(h.client.debugState().inFlight).toEqual([]);
    expect(h.client.getState().status).toBe("error");

    h.clock.advance(5000);
    expect(patches()).toHaveLength(3);
    h.client.dispose();
  });

  it("drops a rejected batch from the ack queue so a later ack settles the right patch", () => {
    const h = makeHarness();
    const ws = openInit(h, v2Init({ elements: [el("a", 1, 1)] }));
    h.client.localChange([el("a", 2, 5)], {});
    h.clock.advance(120);
    h.client.localChange([el("a", 3, 6)], {});
    h.clock.advance(120);
    expect(ws.sentJson().filter((m) => m.type === "patch")).toHaveLength(2);

    // First batch (a v2) is rejected; the second batch (a v3) is later acked.
    ws.receive({ type: "error", error: "invalid-patch" });
    expect(h.client.getState().status).toBe("error");
    expect(h.client.debugState().inFlight).toHaveLength(1);
    expect(h.client.debugState().pending).toEqual(["a"]);

    ws.receive({ type: "ack", seq: 2 });
    expect(h.client.getState().status).toBe("saved");
    expect(h.client.debugState().pending).toEqual([]);
    expect(h.client.debugState().inFlight).toEqual([]);
    expect(h.client.debugState().sent.a).toEqual({ version: 3, versionNonce: 6 });
    h.client.dispose();
  });

  it("keeps a rejected pending edit across reconnect without auto-retrying it", () => {
    const h = makeHarness();
    const ws1 = openInit(h, v2Init({ elements: [el("a", 1, 1)] }));
    h.client.localChange([el("a", 2, 5)], {});
    h.clock.advance(120);
    ws1.receive({ type: "error", error: "invalid-patch" });
    expect(h.client.getState().status).toBe("error");

    ws1.serverClose(1006);
    expect(h.client.getState().status).toBe("offline");
    h.clock.advance(500);
    const ws2 = h.lastSocket();
    ws2.open();
    h.resetActions();
    ws2.receive(v2Init({ seq: 4, elements: [el("a", 1, 1)] }));

    const initAction = [...h.actions()].reverse().find((a) => (a.action as { type: string }).type === "init")?.action as
      | { elements: El[] }
      | undefined;
    expect(initAction?.elements.find((e) => e.id === "a")?.version).toBe(2);
    expect(h.client.getState().status).toBe("error");
    h.clock.advance(1000);
    expect(ws2.sentJson().filter((m) => m.type === "patch")).toHaveLength(0);
    expect(h.client.debugState().pending).toEqual(["a"]);
    h.client.dispose();
  });

  it("reconnects with 0.5, 1, 2 s backoff and keeps pending edits", () => {
    const h = makeHarness();
    const ws1 = openInit(h, v2Init());
    h.client.localChange([el("x", 1, 1)], {});
    h.clock.advance(120);
    expect(ws1.sentJson().filter((m) => m.type === "patch")).toHaveLength(1);
    ws1.serverClose(1006);
    expect(h.sockets).toHaveLength(1);

    h.clock.advance(499);
    expect(h.sockets).toHaveLength(1);
    h.clock.advance(1);
    expect(h.sockets).toHaveLength(2);
    const ws2 = h.lastSocket();
    ws2.serverClose(1006); // closes before open
    h.clock.advance(999);
    expect(h.sockets).toHaveLength(2);
    h.clock.advance(1);
    expect(h.sockets).toHaveLength(3);
    const ws3 = h.lastSocket();
    ws3.serverClose(1006);
    h.clock.advance(1999);
    expect(h.sockets).toHaveLength(3);
    h.clock.advance(1);
    expect(h.sockets).toHaveLength(4);
    expect(h.client.debugState().pending).toEqual(["x"]);
    h.client.dispose();
  });

  it("falls back when a v1 room answers with a v1 init", () => {
    const h = makeHarness();
    const ws = h.lastSocket();
    ws.open();
    h.resetActions();
    ws.receive({ type: "init", level: "edit", rev: "0", elements: [], files: {}, appState: { viewBackgroundColor: "#ffffff" } });
    expect(h.fallbacks()).toBe(1);
    expect(ws.closed).not.toBeNull();
    expect(ws.readyState).toBe(3);
    // No v2 state update or actions were published for the v1 init.
    expect(h.actions()).toEqual([]);
    expect(isV2Init({ type: "init", v: 2 })).toBe(true);
    expect(isV2Init({ type: "init", level: "edit" })).toBe(false);
    expect(isV2Init(null)).toBe(false);
    h.client.dispose();
  });

  it("handles offline/online by dropping the socket and reconnecting after init", () => {
    const h = makeHarness();
    const ws = openInit(h, v2Init());
    h.client.localChange([el("x", 1, 1)], {});
    h.client.goOffline();
    expect(h.client.getState().status).toBe("offline");
    expect(h.client.debugState().pending).toEqual(["x"]);
    h.clock.advance(1000);
    expect(h.sockets).toHaveLength(1);
    h.client.goOnline();
    expect(h.sockets).toHaveLength(2);
    const ws2 = h.lastSocket();
    ws2.open();
    expect(ws2.sentJson()).toEqual([]);
    ws2.receive(v2Init({ elements: [el("y", 1, 1)] }));
    h.clock.advance(120);
    const patch = ws2.sentJson().find((m) => m.type === "patch") as { elements: El[] } | undefined;
    expect(patch?.elements.map((e) => e.id)).toEqual(["x"]);
    expect(ws).toBeTruthy();
    h.client.dispose();
  });

  it("relays server peer/cursor/restored/deleted messages to the UI", () => {
    const h = makeHarness();
    const ws = openInit(h, v2Init({ peers: [peer("p1", "Ana")] }));
    const initAction = h.actions().find((a) => (a.action as { type: string }).type === "init")?.action as
      | { type: string; peers?: Peer[]; you?: Peer }
      | undefined;
    expect(initAction?.type).toBe("init");
    expect(initAction?.peers?.map((p) => p.id)).toEqual(["p1"]);
    expect(initAction?.you?.id).toBe("you");

    h.resetActions();
    ws.receive({ type: "cursor", id: "p1", x: 5, y: 6, tool: "pointer" });
    ws.receive({ type: "idle", id: "p1" });
    ws.receive({ type: "peer-leave", id: "p1" });
    ws.receive({ type: "restored", seq: 4, snapshotId: 2, by: "Owner" });
    ws.receive({ type: "patch", seq: 5, from: "p2", elements: [el("z", 1, 1)] });
    ws.receive({ type: "deleted" });
    const types = h.actions().map((a) => (a.action as { type: string }).type);
    expect(types).toContain("cursor");
    expect(types).toContain("idle");
    expect(types).toContain("peer-leave");
    expect(types).toContain("restored");
    expect(types).toContain("apply-patch");
    expect(types).toContain("gone");
    expect(h.client.getState().gone).toBe(true);
    h.client.dispose();
  });

  it("does not let a late ack for an older batch downgrade a newer remote winner", () => {
    const h = makeHarness();
    const ws = openInit(h, v2Init({ elements: [el("a", 1, 1)] }));
    h.client.localChange([el("a", 2, 5)], {});
    h.clock.advance(120); // patch v2 is in flight

    // Another peer's v3 wins on the server and reaches us before our stale ack.
    ws.receive({ type: "patch", seq: 1, from: "peer", elements: [el("a", 3, 2)] });
    ws.receive({ type: "ack", seq: 2 });

    h.resetActions();
    // Excalidraw now reports the reconciled remote scene: it must not echo v3.
    h.client.localChange([el("a", 3, 2)], {});
    h.clock.advance(120);
    const patches = ws.sentJson().filter((m) => m.type === "patch");
    expect(patches).toHaveLength(1);
    expect(h.client.debugState().pending).toEqual([]);
    expect(h.client.debugState().sent.a).toEqual({ version: 3, versionNonce: 2 });
    expect(h.client.getState().status).toBe("saved");
    h.client.dispose();
  });

  it("never sends cursors or idle from read-only clients or before init", () => {
    const h = makeHarness();
    const ws = h.lastSocket();
    ws.open();
    h.client.noteCursor(1, 2, "pointer");
    expect(ws.sentJson()).toEqual([]);

    ws.receive(v2Init({ level: "view" }));
    h.client.noteCursor(3, 4, "pointer");
    h.client.noteCursor(5, 6, "laser");
    h.client.noteIdle();
    expect(ws.sentJson()).toEqual([]);
    h.client.dispose();
  });

  it("starts offline without creating a socket until online", () => {
    const h = makeHarness({ offline: true });
    expect(h.sockets).toHaveLength(0);
    expect(h.client.getState().status).toBe("offline");
    h.client.goOnline();
    expect(h.sockets).toHaveLength(1);
    h.client.dispose();
  });
});

describe("cursor, thumbnail and coordinate helpers", () => {
  it("throttles outgoing cursors to at most 20 per second", () => {
    let now = 0;
    const throttle = new CursorThrottle(50, () => now);
    expect(throttle.take()).toBe(true);
    now = 49;
    expect(throttle.take()).toBe(false);
    now = 50;
    expect(throttle.take()).toBe(true);
    let count = 0;
    now = 1000;
    for (let t = 1000; t < 2000; t += 1) {
      now = t;
      if (throttle.take()) count += 1;
    }
    expect(count).toBe(20);
    now = 2000;
    expect(throttle.take()).toBe(true);
    throttle.reset();
    now = 2001;
    expect(throttle.take()).toBe(true);
  });

  it("maps scene coordinates to screen using (scene + scroll) * zoom + offset", () => {
    expect(sceneToScreen(100, 40, { scrollX: 20, scrollY: -10, zoom: 2, offsetLeft: 30, offsetTop: 5 })).toEqual({
      x: (100 + 20) * 2 + 30,
      y: (40 - 10) * 2 + 5,
    });
    expect(sceneToScreen(10, 10, { scrollX: 0, scrollY: 0, zoom: 0.5 })).toEqual({ x: 5, y: 5 });
    expect(sceneToScreen(10, 10, { scrollX: Number.NaN, scrollY: 0, zoom: -1 })).toEqual({ x: 10, y: 10 });
  });

  it("shrinks thumbnails to fit 320x200 without enlarging", () => {
    expect(fitThumbnailSize(1280, 800)).toEqual({ width: 320, height: 200, scale: 0.25 });
    expect(fitThumbnailSize(100, 50)).toEqual({ width: 100, height: 50, scale: 1 });
    const tall = fitThumbnailSize(400, 1600);
    expect(tall?.width).toBe(50);
    expect(tall?.height).toBe(200);
    expect(THUMB_MAX_WIDTH).toBe(320);
    expect(THUMB_MAX_HEIGHT).toBe(200);
    expect(fitThumbnailSize(0, 100)).toBeNull();
    expect(fitThumbnailSize(Number.NaN, 100)).toBeNull();
  });

  it("reads SVG size from attributes or viewBox", () => {
    expect(readSvgSize({ width: "640", height: "480" })).toEqual({ width: 640, height: 480 });
    expect(readSvgSize({ width: "100%", height: "100%", viewBox: "-10 -20 300 150" })).toEqual({
      width: 300,
      height: 150,
    });
    expect(readSvgSize({ width: "640px", height: "480px" })).toEqual({ width: 640, height: 480 });
    expect(readSvgSize({})).toBeNull();
    expect(readSvgSize({ viewBox: "0 0 nope 10" })).toBeNull();
  });

  it("merges init elements preserving server order and appending local-only winners", () => {
    const merged = mergeInitElements([el("a", 1, 1), el("b", 1, 1)], [el("b", 2, 2), el("c", 1, 1)]);
    expect(merged.map((e) => [e.id, e.version])).toEqual([
      ["a", 1],
      ["b", 2],
      ["c", 1],
    ]);
  });
});

it("restores fractional stacking order across reconnects, including tied inserts and local winners", () => {
  const indexed = (id: string, index: string) => el(id, 1, 1, { index });
  const stored = [indexed("top", "a2"), el("legacy"), indexed("z", "a1"), indexed("a", "a1")];
  const merged = mergeInitElements(stored, [indexed("bottom", "a0")]);
  expect(merged.map(e => e.id)).toEqual(["bottom", "legacy", "a", "z", "top"]);
  expect(mergeInitElements(merged, [])).toEqual(merged);
});
