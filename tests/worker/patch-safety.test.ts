import { env, reset, runDurableObjectAlarm, runInDurableObject } from "cloudflare:test";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  MAX_ELEMENT_BYTES,
  MAX_ELEMENT_ID_BYTES,
  MAX_PATCH_BYTES,
  MAX_PATCH_ELEMENTS,
  MAX_VERSION,
  MAX_VERSION_NONCE,
  validatePatch,
} from "../../worker/room/merge";
import {
  TEST_EDIT_KEY,
  closeAllSockets,
  createBoard,
  fetchWorker,
  jsonRequest,
  makeBoardName,
  openSocket,
} from "./helpers";

beforeEach(async () => {
  await reset();
});

afterEach(async () => {
  await closeAllSockets();
});

type AnyMsg = Record<string, any>;

type StoreSpy = {
  getStoredVersions: () => unknown;
  sql: () => { exec: (query: string, ...args: any[]) => any };
};

function roomStub(name: string) {
  return env.ROOM.get(env.ROOM.idFromName(name));
}

function validEl(id: string, version = 1, versionNonce = 1): Record<string, unknown> {
  return { id, version, versionNonce, type: "rectangle" };
}

function tooManyElements(): unknown[] {
  return Array.from({ length: MAX_PATCH_ELEMENTS + 1 }, (_, i) => validEl(`many-${i}`));
}

function perElementTooLarge(): Record<string, unknown> {
  // "é" is 2 UTF-8 bytes per JS code unit: JS length is below the byte cap
  // while the encoded payload is above it.
  return {
    ...validEl("too-large"),
    text: "é".repeat(Math.ceil(MAX_ELEMENT_BYTES / 2) + 100),
  };
}

function overallTooLarge(): unknown[] {
  const payload = "x".repeat(100 * 1024);
  const count = Math.ceil(MAX_PATCH_BYTES / (100 * 1024)) + 1;
  return Array.from({ length: count }, (_, i) => ({
    ...validEl(`overall-${i}`),
    text: payload,
  }));
}

function invalidPatches(): unknown[] {
  return [
    null,
    "not-an-array",
    {},
    { elements: "no" },
    [validEl("neg-version", -1, 1)],
    [validEl("float-version", 1.5, 1)],
    [{ id: "string-version", version: "1", versionNonce: 1 }],
    [validEl("huge-version", MAX_VERSION + 1, 1)],
    [validEl("neg-nonce", 1, -1)],
    [validEl("float-nonce", 1, 1.5)],
    [validEl("huge-nonce", 1, MAX_VERSION_NONCE + 1)],
    [validEl("bad-deleted", 1, 1)].map((el) => ({ ...el, isDeleted: "yes" })),
    [validEl("é".repeat(Math.ceil(MAX_ELEMENT_ID_BYTES / 2) + 1))],
    [{ id: "missing-version", versionNonce: 1 }],
    [{ id: "missing-nonce", version: 1 }],
    perElementTooLarge(),
    tooManyElements(),
    overallTooLarge(),
  ];
}

async function sceneOf(name: string): Promise<AnyMsg> {
  return (await (
    await fetchWorker(`/api/scene?board=${name}&k=${TEST_EDIT_KEY}`)
  ).json()) as AnyMsg;
}

describe("patch validation", () => {
  it("accepts bounded elements at the inclusive limits", () => {
    expect(validatePatch([])).toEqual({ ok: true, elements: [] });
    const edge = {
      id: "edge",
      version: MAX_VERSION,
      versionNonce: MAX_VERSION_NONCE,
      isDeleted: false,
      extra: { nested: true },
    };
    expect(validatePatch([edge])).toEqual({
      ok: true,
      elements: [{ ...edge, isDeleted: false }],
    });
  });

  it("rejects unsafe bounds, count, per-element bytes and overall UTF-8 bytes", () => {
    for (const raw of invalidPatches()) {
      expect(validatePatch(raw)).toEqual({ ok: false, error: "invalid-patch" });
    }
    const elements = [
      { ...validEl("ok"), text: "é".repeat(100) },
    ];
    expect(validatePatch(elements)).toEqual({ ok: true, elements });
  });

  it("returns explicit HTTP v1 invalid-patch errors and leaves the scene untouched", async () => {
    const name = makeBoardName("http-invalid");
    const seeded = { id: "keep", version: 2, versionNonce: 4, type: "rectangle" };
    expect(
      (
        await fetchWorker(
          `/api/save?board=${name}&k=${TEST_EDIT_KEY}`,
          jsonRequest("POST", { elements: [seeded] }),
        )
      ).status,
    ).toBe(200);
    const before = await sceneOf(name);

    const badBodies: unknown[] = [
      null,
      [],
      {},
      { elements: "not-an-array" },
      { elements: [validEl("bad-version", -1, 1)] },
      { elements: [{ id: "bad-nonce", version: 1, versionNonce: -1 }] },
      { elements: tooManyElements() },
      { elements: [perElementTooLarge()] },
      { elements: overallTooLarge() },
    ];
    for (const body of badBodies) {
      const res = await fetchWorker(
        `/api/save?board=${name}&k=${TEST_EDIT_KEY}`,
        jsonRequest("POST", body),
      );
      expect(res.status).toBe(400);
      expect(await res.json()).toEqual({ error: "invalid-patch" });
    }

    const malformed = await fetchWorker(`/api/save?board=${name}&k=${TEST_EDIT_KEY}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: "{not json",
    });
    expect(malformed.status).toBe(400);
    expect(await malformed.json()).toEqual({ error: "invalid-patch" });

    expect(await sceneOf(name)).toEqual(before);
  });

  it("sends WS invalid-patch errors for both v1 saves and v2 patches", async () => {
    const name = makeBoardName("ws-invalid");
    const seeded = { id: "keep", version: 2, versionNonce: 4, type: "rectangle" };
    await fetchWorker(
      `/api/save?board=${name}&k=${TEST_EDIT_KEY}`,
      jsonRequest("POST", { elements: [seeded] }),
    );
    const before = await sceneOf(name);

    const v1 = await openSocket<AnyMsg>(`/api/ws?board=${name}&k=${TEST_EDIT_KEY}`);
    await v1.next((m) => m.type === "init");
    v1.send({ type: "save", elements: [validEl("bad", -1, 1)] });
    expect(await v1.next((m) => m.type === "error")).toEqual({
      type: "error",
      error: "invalid-patch",
    });
    v1.send({ type: "save", elements: tooManyElements() });
    expect(await v1.next((m) => m.type === "error")).toEqual({
      type: "error",
      error: "invalid-patch",
    });
    v1.send({ type: "save" });
    expect(await v1.next((m) => m.type === "error")).toEqual({
      type: "error",
      error: "invalid-patch",
    });
    expect(v1.messages.filter((m) => (m as AnyMsg).type === "saved")).toHaveLength(0);

    const v2 = await openSocket<AnyMsg>(`/api/ws?board=${name}&v=2&k=${TEST_EDIT_KEY}`);
    const init = await v2.next((m) => m.type === "init");
    expect(init.seq).toBe(1);
    v2.send({ type: "patch", elements: [validEl("bad", 1, -1)] });
    expect(await v2.next((m) => m.type === "error")).toEqual({
      type: "error",
      error: "invalid-patch",
    });
    v2.send({ type: "patch" });
    expect(await v2.next((m) => m.type === "error")).toEqual({
      type: "error",
      error: "invalid-patch",
    });
    v2.send({ type: "patch", elements: tooManyElements() });
    expect(await v2.next((m) => m.type === "error")).toEqual({
      type: "error",
      error: "invalid-patch",
    });
    expect(v2.messages.filter((m) => (m as AnyMsg).type === "ack")).toHaveLength(0);
    expect(await sceneOf(name)).toEqual(before);

    // The sockets stay usable after an error.
    v2.send({ type: "patch", elements: [validEl("good", 1, 1)] });
    expect(await v2.next((m) => m.type === "ack")).toEqual({ type: "ack", seq: 2 });
    expect((await sceneOf(name)).elements.map((el: AnyMsg) => el.id)).toEqual(["keep", "good"]);
  });
});

describe("room patch safety regressions", () => {
  it("acks losing and empty patches with the current seq and does not advance rev", async () => {
    const name = makeBoardName("seq-current");
    const a = await openSocket<AnyMsg>(`/api/ws?board=${name}&v=2&k=${TEST_EDIT_KEY}`);
    await a.next((m) => m.type === "init");
    const b = await openSocket<AnyMsg>(`/api/ws?board=${name}&v=2&k=${TEST_EDIT_KEY}`);
    await b.next((m) => m.type === "init");
    await a.next((m) => m.type === "peer-join");

    const winner = { id: "e1", version: 2, versionNonce: 10, type: "rectangle" };
    a.send({ type: "patch", elements: [winner] });
    expect(await a.next((m) => m.type === "ack")).toEqual({ type: "ack", seq: 1 });
    expect(await b.next((m) => m.type === "patch")).toMatchObject({ seq: 1, elements: [winner] });
    const revAfterWin = (await sceneOf(name)).rev;

    b.send({ type: "patch", elements: [{ id: "e1", version: 1, versionNonce: 1, type: "stale" }] });
    expect(await b.next((m) => m.type === "ack")).toEqual({ type: "ack", seq: 1 });
    b.send({ type: "patch", elements: [{ id: "e1", version: 2, versionNonce: 10, type: "dup" }] });
    expect(await b.next((m) => m.type === "ack")).toEqual({ type: "ack", seq: 1 });
    b.send({ type: "patch", elements: [] });
    expect(await b.next((m) => m.type === "ack")).toEqual({ type: "ack", seq: 1 });

    const sceneAfterLosses = await sceneOf(name);
    expect(sceneAfterLosses.rev).toBe(revAfterWin);
    expect(sceneAfterLosses.elements).toEqual([winner]);

    const next = await openSocket<AnyMsg>(`/api/ws?board=${name}&v=2&k=${TEST_EDIT_KEY}`);
    expect((await next.next((m) => m.type === "init")).seq).toBe(1);

    b.send({ type: "patch", elements: [{ id: "e1", version: 3, versionNonce: 1, type: "next" }] });
    expect(await b.next((m) => m.type === "ack")).toEqual({ type: "ack", seq: 2 });
    expect(await a.next((m) => m.type === "patch")).toMatchObject({ seq: 2 });
  });

  it("looks up only incoming ids in SQL, chunked at 100, on v1 and v2 paths", async () => {
    const name = makeBoardName("chunked");
    const chunkSizes: number[] = [];
    let fullLookups = 0;
    await runInDurableObject(roomStub(name), async (instance) => {
      const store = (instance as unknown as { store: StoreSpy }).store;
      store.getStoredVersions = () => {
        fullLookups += 1;
        throw new Error("full element version scan");
      };
      const originalSql = store.sql.bind(store);
      store.sql = () => {
        const sql = originalSql();
        return {
          exec: (query: string, ...args: unknown[]) => {
            if (query.includes("FROM el WHERE id IN")) chunkSizes.push(args.length);
            return sql.exec(query, ...args);
          },
        };
      };
    });

    const v1Elements = Array.from({ length: 205 }, (_, i) => validEl(`v1-${i}`, 1, 1));
    const saved = await fetchWorker(
      `/api/save?board=${name}&k=${TEST_EDIT_KEY}`,
      jsonRequest("POST", { elements: v1Elements }),
    );
    expect(saved.status).toBe(200);
    expect(chunkSizes).toEqual([100, 100, 5]);
    expect(fullLookups).toBe(0);

    // A stale patch across more than one chunk still finds every stored version.
    chunkSizes.length = 0;
    const v2 = await openSocket<AnyMsg>(`/api/ws?board=${name}&v=2&k=${TEST_EDIT_KEY}`);
    await v2.next((m) => m.type === "init");
    v2.send({
      type: "patch",
      elements: v1Elements.slice(0, 150).map((el) => ({ ...el, type: "stale" })),
    });
    expect(await v2.next((m) => m.type === "ack")).toEqual({ type: "ack", seq: 1 });
    expect(chunkSizes).toEqual([100, 50]);

    chunkSizes.length = 0;
    v2.send({
      type: "patch",
      elements: v1Elements.slice(0, 205).map((el) => ({ ...el, version: 2, versionNonce: 2 })),
    });
    expect(await v2.next((m) => m.type === "ack")).toEqual({ type: "ack", seq: 2 });
    expect(chunkSizes).toEqual([100, 100, 5]);
    expect(fullLookups).toBe(0);
    const scene = await sceneOf(name);
    expect(scene.elements).toHaveLength(205);
    expect(scene.elements.every((el: AnyMsg) => el.version === 2)).toBe(true);
  });

  it("does not build a v1 scene for a v2 patch without legacy sockets", async () => {
    const name = makeBoardName("no-v1-scene");
    await runInDurableObject(roomStub(name), async (instance) => {
      const room = instance as unknown as {
        v1Scene: () => unknown;
        __v1SceneCalls: number;
      };
      room.__v1SceneCalls = 0;
      const original = room.v1Scene.bind(room);
      room.v1Scene = () => {
        room.__v1SceneCalls += 1;
        return original();
      };
    });

    const v2 = await openSocket<AnyMsg>(`/api/ws?board=${name}&v=2&k=${TEST_EDIT_KEY}`);
    await v2.next((m) => m.type === "init");
    v2.send({ type: "patch", elements: [validEl("only-v2", 1, 1)] });
    expect(await v2.next((m) => m.type === "ack")).toEqual({ type: "ack", seq: 1 });
    const callsWithoutLegacy = await runInDurableObject(roomStub(name), async (instance) => {
      return (instance as unknown as { __v1SceneCalls: number }).__v1SceneCalls;
    });
    expect(callsWithoutLegacy).toBe(0);

    const v1 = await openSocket<AnyMsg>(`/api/ws?board=${name}&k=${TEST_EDIT_KEY}`);
    await v1.next((m) => m.type === "init");
    await runInDurableObject(roomStub(name), async (instance) => {
      (instance as unknown as { __v1SceneCalls: number }).__v1SceneCalls = 0;
    });
    v2.send({ type: "patch", elements: [validEl("with-v1", 1, 1)] });
    expect(await v2.next((m) => m.type === "ack")).toEqual({ type: "ack", seq: 2 });
    expect(await v1.next((m) => m.type === "scene")).toMatchObject({
      type: "scene",
      elements: expect.arrayContaining([
        expect.objectContaining({ id: "only-v2" }),
        expect.objectContaining({ id: "with-v1" }),
      ]),
    });
    const callsWithLegacy = await runInDurableObject(roomStub(name), async (instance) => {
      return (instance as unknown as { __v1SceneCalls: number }).__v1SceneCalls;
    });
    expect(callsWithLegacy).toBe(1);
  });

  it("compacts old tombstones retaining version/nonce and protects replay and restore", async () => {
    const name = makeBoardName("compact-tombstone");
    const save = (elements: unknown[]) =>
      fetchWorker(
        `/api/save?board=${name}&k=${TEST_EDIT_KEY}`,
        jsonRequest("POST", { elements }),
      );

    const live = { id: "live", version: 1, versionNonce: 1, type: "ellipse" };
    const oldDead = { id: "old-dead", version: 1, versionNonce: 7, type: "rectangle" };
    await save([oldDead, live]);
    const history = (await (
      await fetchWorker(`/api/board/history?board=${name}&k=${TEST_EDIT_KEY}`)
    ).json()) as { snapshots: AnyMsg[] };
    const snapshotId = history.snapshots[0]!.id as number;

    const deleted = { id: "old-dead", version: 5, versionNonce: 42, type: "rectangle", isDeleted: true };
    await save([deleted]);
    await runInDurableObject(roomStub(name), async (_instance, state) => {
      state.storage.sql.exec(
        "UPDATE el SET at = ? WHERE id = 'old-dead'",
        Date.now() - 8 * 24 * 60 * 60_000,
      );
    });
    expect(await runDurableObjectAlarm(roomStub(name))).toBe(true);

    const row = await runInDurableObject(roomStub(name), async (_instance, state) => {
      return state.storage.sql
        .exec<{ id: string; version: number; nonce: number; deleted: number; json: string | null; at: number }>(
          "SELECT id, version, nonce, deleted, json, at FROM el WHERE id = 'old-dead'",
        )
        .toArray()[0];
    });
    expect(row).toMatchObject({
      id: "old-dead",
      version: 5,
      nonce: 42,
      deleted: 1,
      json: null,
    });
    expect((await sceneOf(name)).elements.map((el: AnyMsg) => el.id)).toEqual(["live"]);

    const v2 = await openSocket<AnyMsg>(`/api/ws?board=${name}&v=2&k=${TEST_EDIT_KEY}`);
    const v2Init = await v2.next((m) => m.type === "init");
    const seqBeforeStale = v2Init.seq as number;
    v2.send({
      type: "patch",
      elements: [{ id: "old-dead", version: 4, versionNonce: 0, type: "stale" }],
    });
    expect(await v2.next((m) => m.type === "ack")).toEqual({ type: "ack", seq: seqBeforeStale });
    expect((await sceneOf(name)).elements.map((el: AnyMsg) => el.id)).toEqual(["live"]);

    const restore = await fetchWorker(
      `/api/board/restore?board=${name}&k=${TEST_EDIT_KEY}`,
      jsonRequest("POST", { snapshotId }),
    );
    expect(restore.status).toBe(200);
    const restoreBody = (await restore.json()) as AnyMsg;
    const restoredMessages = [
      await v2.next((m) => m.type === "restored"),
      await v2.next((m) => m.type === "patch" && m.from === "restore"),
    ];
    expect(restoredMessages[0]!.snapshotId).toBe(snapshotId);

    const sceneAfterRestore = await sceneOf(name);
    const restoredDead = sceneAfterRestore.elements.find((el: AnyMsg) => el.id === "old-dead");
    expect(restoredDead).toMatchObject({ id: "old-dead", version: 6 });
    expect(restoredDead.isDeleted).not.toBe(true);

    // A stale deletion from before the restore must still lose.
    v2.send({ type: "patch", elements: [deleted] });
    expect(await v2.next((m) => m.type === "ack")).toEqual({
      type: "ack",
      seq: restoreBody.seq,
    });
    const finalScene = await sceneOf(name);
    const finalDead = finalScene.elements.find((el: AnyMsg) => el.id === "old-dead");
    expect(finalDead).toMatchObject({ id: "old-dead", version: 6 });
    expect(finalDead.isDeleted).not.toBe(true);
  });

  it("keeps legacy scenes with missing version fields readable and importable", async () => {
    const name = makeBoardName("legacy-shape");
    await runInDurableObject(roomStub(name), async (_instance, state) => {
      await state.storage.put("doc", {
        rev: "legacy-rev",
        elements: [{ id: "legacy-old", type: "rectangle", custom: "kept" }],
        files: {},
        appState: { viewBackgroundColor: "#123456" },
      });
    });
    const scene = await sceneOf(name);
    expect(scene).toMatchObject({
      rev: "legacy-rev",
      elements: [{ id: "legacy-old", version: 0, versionNonce: 0, type: "rectangle", custom: "kept" }],
    });
  });
});
