import { describe, expect, it } from "vitest";
import {
  SAVE_DEBOUNCE_MS,
  SyncEngine,
  mergeElements,
  nonDeleted,
  reconnectDelay,
  sceneSignature,
  type SyncAction,
} from "../../app/board/sync-core";
import type { El, Files, V1ClientMsg } from "../../shared/protocol";

function el(id: string, version: number, extra: Partial<El> = {}): El {
  return { id, version, versionNonce: 100, isDeleted: false, ...extra };
}

function initMsg(elements: El[] = [], level: "edit" | "view" = "edit") {
  return {
    type: "init" as const,
    level,
    rev: "1",
    elements,
    files: {} as Files,
    appState: { viewBackgroundColor: "#ffffff" },
  };
}

function sceneMsg(elements: El[], rev = "2") {
  return { type: "scene" as const, rev, elements, files: {} as Files };
}

function done(engine: SyncEngine, elements: El[], files: Files = {}) {
  const sent: V1ClientMsg[] = [];
  const result = engine.flush((msg) => {
    sent.push(msg);
    return true;
  });
  return { sent, result };
}

function types(actions: SyncAction[]): string[] {
  return actions.map((a) => a.type);
}

describe("v1 protocol helpers", () => {
  it("signs only visible elements as id:version:versionNonce", () => {
    const visible = [el("a", 1), el("b", 2, { versionNonce: 7 })];
    expect(sceneSignature(visible)).toBe("a:1:100|b:2:7");
    expect(sceneSignature([el("a", 1), el("gone", 4, { isDeleted: true })])).toBe("a:1:100");
    expect(nonDeleted([el("a", 1), el("gone", 4, { isDeleted: true })])).toHaveLength(1);
  });

  it("backs off 0.5s, 1s, 2s, 4s, 8s and caps at 10s", () => {
    expect([0, 1, 2, 3, 4, 5, 6, 20].map(reconnectDelay)).toEqual([500, 1000, 2000, 4000, 8000, 10000, 10000, 10000]);
    expect(reconnectDelay(-3)).toBe(500);
  });

  it("merges local and remote elements by version with incomingWins tie-break", () => {
    const local = [el("a", 2, { versionNonce: 10, from: "local" }), el("localOnly", 1)];
    const remote = [el("a", 2, { versionNonce: 5, from: "remote" }), el("remoteOnly", 1)];
    const merged = mergeElements(local, remote);
    expect(merged.map((e) => e.id)).toEqual(["a", "localOnly", "remoteOnly"]);
    // Lower versionNonce wins on a version tie, matching reconcileElements.
    expect(merged[0].from).toBe("remote");
    // A local deletion tombstone is preserved when remote has an older copy.
    const deletion = el("b", 3, { isDeleted: true });
    expect(mergeElements([deletion], [el("b", 2)])[0].isDeleted).toBe(true);
  });

  it("uses a 600 ms save debounce", () => {
    expect(SAVE_DEBOUNCE_MS).toBe(600);
  });
});

describe("SyncEngine edit flow", () => {
  it("waits for init, then saves whole scene after 600ms and ignores its echo", () => {
    const engine = new SyncEngine({ view: false });
    expect(engine.onOpen().status).toBe("connecting");
    const opened = engine.onMessage(initMsg());
    expect(opened.status).toBe("live");
    expect(types(opened.actions)).toContain("apply-scene");
    expect(types(opened.actions)).toContain("cancel-save");

    const local = [el("a", 1), el("b", 1)];
    const change = engine.localChange(local, {});
    expect(change.status).toBe("saving");
    expect(change.actions).toContainEqual({ type: "schedule-save", delay: 600 });

    const { sent, result } = done(engine, local);
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({ type: "save", elements: local, files: {} });
    expect(result.status).toBe("saving");

    // Echo of our own save: no apply, no resave.
    const echo = engine.onMessage(sceneMsg(local));
    expect(types(echo.actions)).not.toContain("apply-scene");
    expect(types(echo.actions)).toContain("cancel-save");
    const saved = engine.onMessage({ type: "saved", rev: "2" });
    expect(saved.status).toBe("saved");
    expect(saved.lastSavedAt).not.toBeNull();
  });

  it("applies a remote scene when there is no pending local work", () => {
    const engine = new SyncEngine({ view: false });
    engine.onOpen();
    engine.onMessage(initMsg());
    const remote = [el("a", 3)];
    const result = engine.onMessage(sceneMsg(remote));
    const apply = result.actions.find((a) => a.type === "apply-scene");
    expect(apply && apply.type === "apply-scene" ? apply.scene.elements : null).toEqual(remote);
    expect(result.status).toBe("live");
  });

  it("keeps pending local edits when a remote scene arrives and queues a merged save", () => {
    const engine = new SyncEngine({ view: false });
    engine.onOpen();
    engine.onMessage(initMsg([el("shared", 1)]));
    // Local edit before debounce fires.
    const local = [el("shared", 1), el("mine", 1)];
    expect(engine.localChange(local, {}).status).toBe("saving");

    const remote = [el("shared", 2), el("theirs", 1)];
    const result = engine.onMessage(sceneMsg(remote));
    const apply = result.actions.find((a) => a.type === "apply-scene");
    expect(apply && apply.type === "apply-scene" ? apply.scene.elements.map((e) => e.id) : []).toEqual([
      "shared",
      "mine",
      "theirs",
    ]);
    expect(apply && apply.type === "apply-scene" ? apply.scene.sig : "").toBe(sceneSignature([el("shared", 2), el("mine", 1), el("theirs", 1)]));
    expect(result.actions).toContainEqual({ type: "schedule-save", delay: 600 });
    expect(result.status).toBe("saving");

    const { sent } = done(engine, []);
    expect(sent).toHaveLength(1);
    const save = sent[0];
    expect(save.type).toBe("save");
    if (save.type === "save") {
      expect(save.elements.map((e) => e.id)).toEqual(["shared", "mine", "theirs"]);
    }
  });

  it("does not lose a local edit made while an earlier save is waiting for its ack", () => {
    const engine = new SyncEngine({ view: false });
    engine.onOpen();
    engine.onMessage(initMsg());
    const first = [el("a", 1)];
    engine.localChange(first, {});
    done(engine, first);

    // Edit again before saved/scene come back.
    const second = [el("a", 2)];
    expect(engine.localChange(second, {}).actions).toContainEqual({ type: "schedule-save", delay: 600 });

    // Ack for the first save arrives.
    expect(engine.onMessage({ type: "saved", rev: "2" }).status).toBe("saving");
    const { sent } = done(engine, second);
    expect(sent).toHaveLength(1);
    expect((sent[0] as Extract<V1ClientMsg, { type: "save" }>).elements).toEqual(second);
  });

  it("merges unconfirmed edits with server state after a reconnect init", () => {
    const engine = new SyncEngine({ view: false });
    engine.onOpen();
    engine.onMessage(initMsg([el("old", 1)]));
    const local = [el("old", 1), el("offlineEdit", 1)];
    engine.localChange(local, {});
    engine.onClose(1006);
    expect(engine.getState().status).toBe("offline");

    engine.onOpen();
    const result = engine.onMessage(initMsg([el("old", 1), el("remoteWhileAway", 1)]));
    const apply = result.actions.find((a) => a.type === "apply-scene");
    expect(apply && apply.type === "apply-scene" ? apply.scene.elements.map((e) => e.id) : []).toEqual([
      "old",
      "offlineEdit",
      "remoteWhileAway",
    ]);
    expect(result.actions).toContainEqual({ type: "schedule-save", delay: 600 });
    expect(result.status).toBe("saving");
  });

  it("saves only non-deleted elements", () => {
    const engine = new SyncEngine({ view: false });
    engine.onOpen();
    engine.onMessage(initMsg([el("a", 1)]));
    const withTombstone = [el("a", 2, { isDeleted: true })];
    engine.localChange(withTombstone, {});
    const { sent } = done(engine, withTombstone);
    expect((sent[0] as Extract<V1ClientMsg, { type: "save" }>).elements).toEqual([]);
  });

  it("does not lose pre-init local edits", () => {
    const engine = new SyncEngine({ view: false });
    const early = [el("early", 1)];
    const beforeInit = engine.localChange(early, {});
    expect(beforeInit.actions).toContainEqual({ type: "cancel-save" });
    engine.onOpen();
    const init = engine.onMessage(initMsg([el("server", 1)]));
    const apply = init.actions.find((a) => a.type === "apply-scene");
    expect(apply && apply.type === "apply-scene" ? apply.scene.elements.map((e) => e.id) : []).toEqual([
      "early",
      "server",
    ]);
    expect(init.actions).toContainEqual({ type: "schedule-save", delay: 600 });
  });

  it("never writes in view mode, even if the server init says edit", () => {
    const engine = new SyncEngine({ view: true });
    expect(engine.getState().status).toBe("readonly");
    engine.onOpen();
    const init = engine.onMessage(initMsg([el("a", 1)], "edit"));
    expect(init.readonly).toBe(true);
    expect(init.status).toBe("readonly");
    const change = engine.localChange([el("a", 2)], {});
    expect(change.actions).not.toContainEqual({ type: "schedule-save", delay: 600 });
    const { sent } = done(engine, []);
    expect(sent).toHaveLength(0);
    // Remote updates still render for viewers.
    const remote = engine.onMessage(sceneMsg([el("a", 2), el("b", 1)]));
    const apply = remote.actions.find((a) => a.type === "apply-scene");
    expect(apply && apply.type === "apply-scene" ? apply.scene.elements.length : 0).toBe(2);
  });

  it("switches to read-only when the server init level is view or save is rejected", () => {
    const fromInit = new SyncEngine({ view: false });
    fromInit.onOpen();
    const init = fromInit.onMessage(initMsg([el("a", 1)], "view"));
    expect(init.readonly).toBe(true);
    expect(init.status).toBe("readonly");
    expect(fromInit.localChange([el("a", 2)], {}).actions).not.toContainEqual({ type: "schedule-save", delay: 600 });

    const fromError = new SyncEngine({ view: false });
    fromError.onOpen();
    fromError.onMessage(initMsg());
    const err = fromError.onMessage({ type: "error", error: "read-only" });
    expect(err.readonly).toBe(true);
    expect(err.status).toBe("readonly");
    expect(err.actions).toContainEqual({ type: "cancel-save" });
  });

  it("treats deleted message and close 4404 as gone", () => {
    const viaMessage = new SyncEngine({ view: false });
    viaMessage.onOpen();
    viaMessage.onMessage(initMsg());
    const gone = viaMessage.onMessage({ type: "deleted" });
    expect(gone.gone).toBe(true);
    expect(gone.status).toBe("error");
    expect(gone.actions).toContainEqual({ type: "gone" });

    const viaClose = new SyncEngine({ view: false });
    viaClose.onOpen();
    viaClose.onMessage(initMsg());
    const closed = viaClose.onClose(4404);
    expect(closed.gone).toBe(true);
    expect(closed.actions).toContainEqual({ type: "gone" });
    // Further local changes and messages are ignored once gone.
    expect(viaClose.localChange([el("a", 1)], {}).status).toBe("error");
  });

  it("handles invalid-patch without false saved state, retry loop or lost local scene", () => {
    const engine = new SyncEngine({ view: false, now: () => 999 });
    engine.onOpen();
    engine.onMessage(initMsg([el("a", 1)]));

    const big = [el("a", 1), el("oversized", 1)];
    expect(engine.localChange(big, {}).actions).toContainEqual({ type: "schedule-save", delay: 600 });
    const first = done(engine, big);
    expect(first.sent).toHaveLength(1);
    expect(first.result.status).toBe("saving");

    const err = engine.onMessage({ type: "error", error: "invalid-patch" });
    expect(err.status).toBe("error");
    expect(err.lastSavedAt).toBeNull();
    expect(err.actions).toContainEqual({ type: "cancel-save" });
    expect(engine.debugState().inFlight).toEqual([]);

    // Same rejected snapshot is neither resaved nor auto-queued.
    const again = done(engine, big);
    expect(again.sent).toHaveLength(0);
    expect(again.result.status).toBe("error");

    // A remote scene merges with the rejected local edit, but is not saved back.
    const remote = engine.onMessage(sceneMsg([el("a", 1), el("theirs", 1)]));
    const apply = remote.actions.find((a) => a.type === "apply-scene");
    expect(apply && apply.type === "apply-scene" ? apply.scene.elements.map((e) => e.id) : []).toEqual([
      "a",
      "oversized",
      "theirs",
    ]);
    expect(remote.status).toBe("error");
    expect(remote.actions).not.toContainEqual({ type: "schedule-save", delay: 600 });
    expect(remote.actions).toContainEqual({ type: "cancel-save" });
    expect(done(engine, []).sent).toHaveLength(0);

    // A genuinely new local scene is allowed to try again and can be saved.
    const smaller = [el("a", 2), el("theirs", 1)];
    const change = engine.localChange(smaller, {});
    expect(change.status).toBe("saving");
    expect(change.actions).toContainEqual({ type: "schedule-save", delay: 600 });
    const retry = done(engine, smaller);
    expect(retry.sent).toHaveLength(1);
    expect((retry.sent[0] as Extract<V1ClientMsg, { type: "save" }>).elements.map((e) => e.id)).toEqual(["a", "theirs"]);
    expect(engine.onMessage({ type: "saved", rev: "3" }).status).toBe("saved");
  });

  it("retries a rejected scene on reconnect, stops after rejection, and resets on new edits", () => {
    const engine = new SyncEngine({ view: false });
    engine.onOpen();
    engine.onMessage(initMsg([el("a", 1)]));
    const first = [el("a", 2)];
    engine.localChange(first, {});
    expect(done(engine, first).sent).toHaveLength(1);
    expect(engine.onMessage({ type: "error", error: "invalid-patch" }).status).toBe("error");

    engine.onClose(1006);
    engine.onOpen();
    const retryInit = engine.onMessage(initMsg([el("a", 1)]));
    expect(retryInit.status).toBe("saving");
    expect(retryInit.actions).toContainEqual({ type: "schedule-save", delay: 600 });
    const retry = done(engine, []);
    expect(retry.sent).toHaveLength(1);
    expect((retry.sent[0] as Extract<V1ClientMsg, { type: "save" }>).elements.map((e) => [e.id, e.version])).toEqual([
      ["a", 2],
    ]);

    // Rejected again: reconnect no longer auto-retries until the scene changes.
    expect(engine.onMessage({ type: "error", error: "invalid-patch" }).status).toBe("error");
    engine.onClose(1006);
    engine.onOpen();
    const noLoop = engine.onMessage(initMsg([el("a", 1)]));
    expect(noLoop.status).toBe("error");
    expect(noLoop.actions).not.toContainEqual({ type: "schedule-save", delay: 600 });
    expect(done(engine, []).sent).toHaveLength(0);

    // A genuinely new local scene resets the bounded retry allowance.
    const next = [el("a", 3)];
    const changed = engine.localChange(next, {});
    expect(changed.status).toBe("saving");
    expect(changed.actions).toContainEqual({ type: "schedule-save", delay: 600 });
    expect(done(engine, next).sent).toHaveLength(1);
    expect(engine.onMessage({ type: "saved", rev: "4" }).status).toBe("saved");
  });

  it("drops a rejected save from the in-flight queue so a later saved settles the right snapshot", () => {
    const engine = new SyncEngine({ view: false, now: () => 123 });
    engine.onOpen();
    engine.onMessage(initMsg([el("a", 1)]));

    const first = [el("a", 2)];
    const second = [el("a", 3)];
    engine.localChange(first, {});
    expect(done(engine, first).sent).toHaveLength(1);
    engine.localChange(second, {});
    expect(done(engine, second).sent).toHaveLength(1);
    expect(engine.debugState().inFlight).toEqual([sceneSignature(first), sceneSignature(second)]);

    const err = engine.onMessage({ type: "error", error: "invalid-patch" });
    expect(err.status).toBe("error");
    expect(engine.debugState().inFlight).toEqual([sceneSignature(second)]);

    const saved = engine.onMessage({ type: "saved", rev: "4" });
    expect(saved.status).toBe("saved");
    expect(saved.lastSavedAt).toBe(123);
    expect(engine.debugState().serverSig).toBe(sceneSignature(second));
    expect(engine.debugState().inFlight).toEqual([]);
  });

  it("keeps a rejected local scene across reconnect without auto-retrying it once the bounded retry is spent", () => {
    const engine = new SyncEngine({ view: false });
    engine.onOpen();
    engine.onMessage(initMsg([el("a", 1)]));
    const local = [el("a", 2)];
    engine.localChange(local, {});
    expect(done(engine, local).sent).toHaveLength(1);
    engine.onMessage({ type: "error", error: "invalid-patch" });

    engine.onClose(1006);
    expect(engine.getState().status).toBe("offline");
    engine.onOpen();
    // First reconnect gets one bounded automatic retry and sends it.
    const firstInit = engine.onMessage(initMsg([el("a", 1)]));
    const firstApply = firstInit.actions.find((a) => a.type === "apply-scene");
    expect(firstApply && firstApply.type === "apply-scene" ? firstApply.scene.elements.map((e) => [e.id, e.version]) : []).toEqual([
      ["a", 2],
    ]);
    expect(firstInit.status).toBe("saving");
    expect(firstInit.actions).toContainEqual({ type: "schedule-save", delay: 600 });
    expect(done(engine, []).sent).toHaveLength(1);

    // The retry is rejected too: the budget is spent, so another reconnect
    // must preserve the scene without entering an automatic rejection loop.
    engine.onMessage({ type: "error", error: "invalid-patch" });
    engine.onClose(1006);
    engine.onOpen();
    const secondInit = engine.onMessage(initMsg([el("a", 1)]));
    const secondApply = secondInit.actions.find((a) => a.type === "apply-scene");
    expect(secondApply && secondApply.type === "apply-scene" ? secondApply.scene.elements.map((e) => [e.id, e.version]) : []).toEqual([
      ["a", 2],
    ]);
    expect(secondInit.status).toBe("error");
    expect(secondInit.actions).not.toContainEqual({ type: "schedule-save", delay: 600 });
    expect(secondInit.actions).toContainEqual({ type: "cancel-save" });
    expect(done(engine, []).sent).toHaveLength(0);
  });

  it("keeps the scene when an empty init has no elements to fit", () => {
    const engine = new SyncEngine({ view: false });
    engine.onOpen();
    const init = engine.onMessage(initMsg());
    const apply = init.actions.find((a) => a.type === "apply-scene");
    expect(apply && apply.type === "apply-scene" ? apply.scene.fitToContent : true).toBe(false);
  });
});
