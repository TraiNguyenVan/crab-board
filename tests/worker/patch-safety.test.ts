import { env, reset, runDurableObjectAlarm, runInDurableObject } from "cloudflare:test";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { gzipSnapshot } from "../../worker/room/history";
import {
  MAX_ELEMENT_BYTES,
  MAX_ELEMENT_ID_BYTES,
  MAX_INVALID_IDS,
  MAX_PATCH_BYTES,
  MAX_PATCH_ELEMENTS,
  MAX_V1_APP_STATE_BYTES,
  MAX_V1_ELEMENT_BYTES,
  MAX_V1_FILES,
  MAX_V1_FILES_BYTES,
  MAX_V1_PATCH_ELEMENTS,
  MAX_V1_SAVE_BYTES,
  MAX_V2_MESSAGE_BYTES,
  MAX_VERSION,
  MAX_VERSION_NONCE,
  V1_PATCH_LIMITS,
  validatePatch,
} from "../../worker/room/merge";
import {
  TEST_EDIT_KEY,
  closeAllSockets,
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

async function seedStoredLegacyElements(
  name: string,
  elements: readonly Record<string, unknown>[],
): Promise<void> {
  await runInDurableObject(roomStub(name), async (_instance, state) => {
    await state.storage.put("doc", { elements, files: {}, appState: {} });
  });
}

function validEl(id: string, version = 1, versionNonce = 1): Record<string, unknown> {
  return { id, version, versionNonce, type: "rectangle" };
}

function tooManyElements(): unknown[] {
  return Array.from({ length: MAX_PATCH_ELEMENTS + 1 }, (_, i) => validEl(`many-${i}`));
}

function v1TooManyElements(): unknown[] {
  return Array.from({ length: MAX_V1_PATCH_ELEMENTS + 1 }, (_, i) => ({
    id: `v1-many-${i}`,
    version: 0,
    versionNonce: 0,
  }));
}

function perElementTooLarge(): Record<string, unknown> {
  // "é" is 2 UTF-8 bytes per JS code unit: JS length is below the byte cap
  // while the encoded payload is above it.
  return {
    ...validEl("too-large"),
    text: "é".repeat(Math.ceil(MAX_ELEMENT_BYTES / 2) + 100),
  };
}

function v1PerElementTooLarge(): Record<string, unknown> {
  return {
    ...validEl("v1-too-large"),
    text: "é".repeat(Math.ceil(MAX_V1_ELEMENT_BYTES / 2) + 100),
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

interface InvalidCase {
  raw: unknown;
  hints?: { invalidIds?: string[]; split?: boolean };
}

function invalidPatches(): InvalidCase[] {
  return [
    { raw: null },
    { raw: "not-an-array" },
    { raw: {} },
    { raw: { elements: "no" } },
    { raw: [null] },
    { raw: [validEl("neg-version", -1, 1)], hints: { invalidIds: ["neg-version"] } },
    { raw: [validEl("float-version", 1.5, 1)], hints: { invalidIds: ["float-version"] } },
    { raw: [{ id: "string-version", version: "1", versionNonce: 1 }], hints: { invalidIds: ["string-version"] } },
    { raw: [validEl("huge-version", MAX_VERSION + 1, 1)], hints: { invalidIds: ["huge-version"] } },
    { raw: [validEl("neg-nonce", 1, -1)], hints: { invalidIds: ["neg-nonce"] } },
    { raw: [validEl("float-nonce", 1, 1.5)], hints: { invalidIds: ["float-nonce"] } },
    { raw: [validEl("huge-nonce", 1, MAX_VERSION_NONCE + 1)], hints: { invalidIds: ["huge-nonce"] } },
    {
      raw: [{ ...validEl("bad-deleted", 1, 1), isDeleted: "yes" }],
      hints: { invalidIds: ["bad-deleted"] },
    },
    { raw: [validEl("é".repeat(Math.ceil(MAX_ELEMENT_ID_BYTES / 2) + 1))] },
    { raw: [{ id: "missing-version", versionNonce: 1 }], hints: { invalidIds: ["missing-version"] } },
    { raw: [{ id: "missing-nonce", version: 1 }], hints: { invalidIds: ["missing-nonce"] } },
    { raw: [perElementTooLarge()], hints: { invalidIds: ["too-large"] } },
    { raw: tooManyElements(), hints: { split: true } },
    { raw: overallTooLarge(), hints: { split: true } },
  ];
}

async function sceneOf(name: string): Promise<AnyMsg> {
  return (await (
    await fetchWorker(`/api/scene?board=${name}&k=${TEST_EDIT_KEY}`)
  ).json()) as AnyMsg;
}

async function saveV1(name: string, body: unknown): Promise<Response> {
  return fetchWorker(`/api/save?board=${name}&k=${TEST_EDIT_KEY}`, jsonRequest("POST", body));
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

  it("keeps v1 saves on their own larger limits", () => {
    // 2001 elements are valid for a whole-scene v1 save but not a v2 patch.
    const many = Array.from({ length: MAX_PATCH_ELEMENTS + 1 }, (_, i) => validEl(`ok-${i}`));
    expect(validatePatch(many).ok).toBe(false);
    const v1Result = validatePatch(many, V1_PATCH_LIMITS);
    expect(v1Result.ok).toBe(true);
    if (v1Result.ok) expect(v1Result.elements).toHaveLength(MAX_PATCH_ELEMENTS + 1);
    // A v2-oversized element and total still fit v1.
    expect(validatePatch([perElementTooLarge()]).ok).toBe(false);
    expect(validatePatch([perElementTooLarge()], V1_PATCH_LIMITS).ok).toBe(true);
    expect(validatePatch(overallTooLarge()).ok).toBe(false);
    expect(validatePatch(overallTooLarge(), V1_PATCH_LIMITS).ok).toBe(true);
    // v1 has its own per-element bound.
    expect(validatePatch([v1PerElementTooLarge()], V1_PATCH_LIMITS)).toEqual({
      ok: false,
      error: "invalid-patch",
      invalidIds: ["v1-too-large"],
    });
    expect(validatePatch(v1TooManyElements(), V1_PATCH_LIMITS, () => true)).toEqual({
      ok: false,
      error: "invalid-patch",
      split: true,
    });
    const overAggregate = {
      ...validEl("legacy-over-aggregate", MAX_VERSION + 1, 1),
      text: "x".repeat(V1_PATCH_LIMITS.maxPatchBytes),
    };
    expect(validatePatch([overAggregate], V1_PATCH_LIMITS, () => true)).toEqual({
      ok: false,
      error: "invalid-patch",
      split: true,
    });
  });

  it("rejects unsafe bounds, count, per-element bytes and overall UTF-8 bytes with hints", () => {
    for (const { raw, hints } of invalidPatches()) {
      expect(validatePatch(raw)).toEqual({
        ok: false,
        error: "invalid-patch",
        ...(hints ?? {}),
      });
    }
    const elements = [{ ...validEl("ok"), text: "é".repeat(100) }];
    expect(validatePatch(elements)).toEqual({ ok: true, elements });
  });

  it("bounds, de-duplicates and reports invalidIds for individual element violations", () => {
    const dup = Array.from({ length: 3 }, () => validEl("same-bad", -1, 1));
    expect(validatePatch(dup)).toEqual({
      ok: false,
      error: "invalid-patch",
      invalidIds: ["same-bad"],
    });
    const manyBad = Array.from({ length: MAX_INVALID_IDS + 5 }, (_, i) =>
      validEl(`bad-${i}`, -1, 1),
    );
    const result = validatePatch(manyBad);
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.invalidIds).toHaveLength(MAX_INVALID_IDS);
      expect(result.invalidIds?.[0]).toBe("bad-0");
    }
  });

  it("reports aggregate violations as split and can combine both hints", () => {
    const limits = { maxElements: 5, maxElementBytes: 200, maxPatchBytes: 250 };
    const big = "x".repeat(90);
    expect(validatePatch([{ ...validEl("a"), text: big }], limits).ok).toBe(true);
    expect(validatePatch([{ ...validEl("a"), text: big }, { ...validEl("b"), text: big }], limits)).toEqual({
      ok: false,
      error: "invalid-patch",
      split: true,
    });
    expect(
      validatePatch(
        [
          { ...validEl("a"), text: big },
          { ...validEl("b"), text: big },
          validEl("bad-version", -1, 1),
        ],
        limits,
      ),
    ).toEqual({
      ok: false,
      error: "invalid-patch",
      split: true,
      invalidIds: ["bad-version"],
    });
    expect(validatePatch(Array.from({ length: 6 }, (_, i) => validEl(`m-${i}`)), limits)).toEqual({
      ok: false,
      error: "invalid-patch",
      split: true,
    });

    const one = [validEl("edge")];
    const serializedBytes = new TextEncoder().encode(JSON.stringify(one)).length;
    expect(
      validatePatch(one, {
        maxElements: 1,
        maxElementBytes: serializedBytes,
        maxPatchBytes: serializedBytes,
      }),
    ).toEqual({ ok: true, elements: one });
    expect(
      validatePatch(one, {
        maxElements: 1,
        maxElementBytes: serializedBytes,
        maxPatchBytes: serializedBytes - 1,
      }),
    ).toEqual({ ok: false, error: "invalid-patch", split: true });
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

    const badBodies: Array<{ body: unknown; invalidIds?: string[] }> = [
      { body: null },
      { body: [] },
      { body: "nope" },
      { body: { elements: "not-an-array" } },
      { body: { elements: [validEl("bad-version", -1, 1)] }, invalidIds: ["bad-version"] },
      { body: { elements: [{ id: "bad-nonce", version: 1, versionNonce: -1 }] }, invalidIds: ["bad-nonce"] },
      { body: { elements: [v1PerElementTooLarge()] }, invalidIds: ["v1-too-large"] },
      { body: { elements: v1TooManyElements() } },
      { body: { files: { f0: { id: "f0", mimeType: "text/plain", dataURL: "x".repeat(MAX_V1_FILES_BYTES) } } } },
      { body: { appState: { text: "x".repeat(MAX_V1_APP_STATE_BYTES) } } },
    ];
    for (const { body, invalidIds } of badBodies) {
      const res = await saveV1(name, body);
      expect(res.status).toBe(400);
      expect(await res.json()).toEqual({
        error: "invalid-patch",
        ...(invalidIds ? { invalidIds } : {}),
      });
    }

    const tooManyFiles: Record<string, unknown> = {};
    for (let i = 0; i <= MAX_V1_FILES; i++) {
      tooManyFiles[`f${i}`] = { id: `f${i}`, mimeType: "text/plain", dataURL: "data:,", created: i };
    }
    const filesCount = await saveV1(name, { files: tooManyFiles });
    expect(filesCount.status).toBe(400);
    expect(await filesCount.json()).toEqual({ error: "invalid-patch" });

    const malformed = await fetchWorker(`/api/save?board=${name}&k=${TEST_EDIT_KEY}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: "{not json",
    });
    expect(malformed.status).toBe(400);
    expect(await malformed.json()).toEqual({ error: "bad json" });

    const oversized = await fetchWorker(`/api/save?board=${name}&k=${TEST_EDIT_KEY}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: "x".repeat(MAX_V1_SAVE_BYTES + 1),
    });
    expect(oversized.status).toBe(413);
    expect(await oversized.json()).toEqual({ error: "save too large" });

    expect(await sceneOf(name)).toEqual(before);
  });

  it("lets v1 HTTP and WebSocket saves resend unchanged invalid legacy elements", async () => {
    const httpName = makeBoardName("unchanged-legacy-http");
    const legacyLongId = {
      id: `legacy-${"x".repeat(MAX_ELEMENT_ID_BYTES)}`,
      version: 3,
      versionNonce: 4,
      type: "rectangle",
    };
    const legacyHighVersion = {
      id: "legacy-high-version",
      version: MAX_VERSION + 1,
      versionNonce: 5,
      type: "ellipse",
    };
    const legacyExtras = Array.from({ length: 99 }, (_, i) => ({
      id: `legacy-extra-${i}`,
      version: MAX_VERSION + 2,
      versionNonce: i + 1,
      type: "rectangle",
    }));
    const storedLegacy = [legacyLongId, legacyHighVersion, ...legacyExtras];
    await seedStoredLegacyElements(httpName, storedLegacy);
    const initial = await sceneOf(httpName);
    const reorderedLongId = Object.fromEntries(Object.entries(legacyLongId).reverse());
    const legacyLookupChunks: number[] = [];
    await runInDurableObject(roomStub(httpName), (instance) => {
      const store = (instance as unknown as { store: StoreSpy }).store;
      const originalSql = store.sql.bind(store);
      store.sql = () => {
        const sql = originalSql();
        return {
          exec: (query: string, ...args: unknown[]) => {
            if (query.includes("SELECT id, json FROM el WHERE id IN")) {
              legacyLookupChunks.push(args.length);
            }
            return sql.exec(query, ...args);
          },
        };
      };
    });

    const httpSave = await saveV1(httpName, {
      elements: [reorderedLongId, legacyHighVersion, ...legacyExtras, validEl("new-http-element")],
    });
    expect(httpSave.status).toBe(200);
    expect(legacyLookupChunks).toEqual([100, 1]);
    const httpScene = await sceneOf(httpName);
    expect(httpScene.elements).toHaveLength(initial.elements.length + 1);
    expect(httpScene.elements).toContainEqual(legacyLongId);
    expect(httpScene.elements).toContainEqual(legacyHighVersion);
    expect(httpScene.elements.map((el: AnyMsg) => el.id)).toContain("new-http-element");

    const wsName = makeBoardName("unchanged-legacy-ws");
    const wsLegacy = {
      id: "legacy-ws-version",
      version: MAX_VERSION + 10,
      versionNonce: 7,
      type: "diamond",
    };
    await seedStoredLegacyElements(wsName, [wsLegacy]);
    const ws = await openSocket<AnyMsg>(`/api/ws?board=${wsName}&k=${TEST_EDIT_KEY}`);
    await ws.next((message) => message.type === "init");
    ws.send({ type: "save", elements: [wsLegacy, validEl("new-ws-element")] });
    expect(await ws.next((message) => message.type === "saved")).toMatchObject({ type: "saved" });
    const wsScene = await sceneOf(wsName);
    expect(wsScene.elements).toContainEqual(wsLegacy);
    expect(wsScene.elements.map((el: AnyMsg) => el.id)).toContain("new-ws-element");
  });

  it("still rejects new or changed invalid elements in v1 whole-scene saves", async () => {
    const name = makeBoardName("bad-legacy");
    const storedLegacy = {
      id: "legacy-high-version",
      version: MAX_VERSION + 1,
      versionNonce: 5,
      type: "ellipse",
    };
    await seedStoredLegacyElements(name, [storedLegacy]);
    const before = await sceneOf(name);

    const changed = await saveV1(name, {
      elements: [{ ...storedLegacy, type: "rectangle" }, validEl("otherwise-valid")],
    });
    expect(changed.status).toBe(400);
    expect(await changed.json()).toEqual({
      error: "invalid-patch",
      invalidIds: [storedLegacy.id],
    });

    const added = await saveV1(name, {
      elements: [storedLegacy, validEl("new-over-limit", MAX_VERSION + 1, 1)],
    });
    expect(added.status).toBe(400);
    expect(await added.json()).toEqual({
      error: "invalid-patch",
      invalidIds: ["new-over-limit"],
    });

    const ws = await openSocket<AnyMsg>(`/api/ws?board=${name}&k=${TEST_EDIT_KEY}`);
    await ws.next((message) => message.type === "init");
    ws.send({ type: "save", elements: [{ ...storedLegacy, type: "rectangle" }] });
    expect(await ws.next((message) => message.type === "error")).toEqual({
      type: "error",
      error: "invalid-patch",
      invalidIds: [storedLegacy.id],
    });
    expect(await sceneOf(name)).toEqual(before);
  });

  it("sends WS invalid-patch errors with hints for v1 saves and v2 patches", async () => {
    const name = makeBoardName("ws-invalid");
    const seeded = { id: "keep", version: 2, versionNonce: 4, type: "rectangle" };
    await saveV1(name, { elements: [seeded] });
    const before = await sceneOf(name);

    const v1 = await openSocket<AnyMsg>(`/api/ws?board=${name}&k=${TEST_EDIT_KEY}`);
    await v1.next((m) => m.type === "init");
    v1.send({ type: "save", elements: [validEl("bad", -1, 1)] });
    expect(await v1.next((m) => m.type === "error")).toEqual({
      type: "error",
      error: "invalid-patch",
      invalidIds: ["bad"],
    });
    v1.send({ type: "save", elements: "not-an-array" });
    expect(await v1.next((m) => m.type === "error")).toEqual({
      type: "error",
      error: "invalid-patch",
    });
    v1.send({ type: "save", elements: v1TooManyElements() });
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
      invalidIds: ["bad"],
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
      split: true,
    });
    v2.send({ type: "patch", elements: [perElementTooLarge()] });
    expect(await v2.next((m) => m.type === "error")).toEqual({
      type: "error",
      error: "invalid-patch",
      invalidIds: ["too-large"],
    });
    v2.send({ type: "patch", elements: overallTooLarge() });
    expect(await v2.next((m) => m.type === "error")).toEqual({
      type: "error",
      error: "invalid-patch",
      split: true,
    });
    expect(v2.messages.filter((m) => (m as AnyMsg).type === "ack")).toHaveLength(0);
    expect(await sceneOf(name)).toEqual(before);

    // The sockets stay usable after an error.
    v2.send({ type: "patch", elements: [validEl("good", 1, 1)] });
    expect(await v2.next((m) => m.type === "ack")).toEqual({ type: "ack", seq: 2 });
    expect((await sceneOf(name)).elements.map((el: AnyMsg) => el.id)).toEqual(["keep", "good"]);
  });

  it("defaults missing v1 elements to [] so files/appState-only saves apply", async () => {
    const name = makeBoardName("missing-elements");
    const appOnly = await saveV1(name, { appState: { viewBackgroundColor: "#123456" } });
    expect(appOnly.status).toBe(200);
    const scene = await sceneOf(name);
    expect(scene.elements).toEqual([]);
    expect(scene.appState).toMatchObject({ viewBackgroundColor: "#123456" });

    const v1 = await openSocket<AnyMsg>(`/api/ws?board=${name}&k=${TEST_EDIT_KEY}`);
    await v1.next((m) => m.type === "init");
    v1.send({
      type: "save",
      files: { f2: { id: "f2", mimeType: "text/plain", dataURL: "data:text/plain,a", created: 2 } },
    });
    expect(await v1.next((m) => m.type === "saved")).toMatchObject({ type: "saved" });
    const withFile = await sceneOf(name);
    expect(withFile.files.f2).toMatchObject({ id: "f2", dataURL: "data:text/plain,a" });

    // An empty save is a valid no-op that keeps the current rev.
    const empty = await saveV1(name, {});
    expect(empty.status).toBe(200);
    expect(await empty.json()).toEqual({ rev: withFile.rev });
  });

  it("preserves large legacy v1 scenes (3000+ elements, >2 MiB) and lets v2 ask to split", async () => {
    const name = makeBoardName("large-v1");
    const pad = "x".repeat(800);
    const elements = Array.from({ length: 3000 }, (_, i) => ({
      ...validEl(`legacy-${i}`, 1, 1),
      text: `${i}:${pad}`,
    }));
    const encoded = new TextEncoder().encode(JSON.stringify(elements)).length;
    expect(elements.length).toBeGreaterThanOrEqual(3000);
    expect(encoded).toBeGreaterThan(2 * 1024 * 1024);

    const saved = await saveV1(name, { elements });
    expect(saved.status).toBe(200);
    const scene = await sceneOf(name);
    expect(scene.elements).toHaveLength(3000);

    const v1 = await openSocket<AnyMsg>(`/api/ws?board=${name}&k=${TEST_EDIT_KEY}`);
    const v1Init = await v1.next((m) => m.type === "init");
    expect(v1Init.elements).toHaveLength(3000);
    v1.send({ type: "save", elements });
    expect(await v1.next((m) => m.type === "saved")).toEqual({
      type: "saved",
      rev: v1Init.rev,
    });

    const v2 = await openSocket<AnyMsg>(`/api/ws?board=${name}&v=2&k=${TEST_EDIT_KEY}`);
    const v2Init = await v2.next((m) => m.type === "init");
    expect(v2Init.elements).toHaveLength(3000);
    v2.send({
      type: "patch",
      elements: elements.map((el) => ({ ...el, version: 2 })),
    });
    expect(await v2.next((m) => m.type === "error")).toEqual({
      type: "error",
      error: "invalid-patch",
      split: true,
    });
    expect((await sceneOf(name)).elements).toHaveLength(3000);
  });

  it("guards raw frame size without mislabelling non-patch frames", async () => {
    const name = makeBoardName("raw-guard");
    const v2 = await openSocket<AnyMsg>(`/api/ws?board=${name}&v=2&k=${TEST_EDIT_KEY}`);
    await v2.next((m) => m.type === "init");

    const pad = "x".repeat(MAX_V2_MESSAGE_BYTES + 100);
    // Oversized non-patch frames on a v2 socket are ignored, not rejected.
    v2.send({ type: "cursor", x: 1, y: 2, tool: "pointer", sel: [pad] });
    v2.send({ type: "save", elements: [validEl("ignored", 1, 1)], pad });
    // A nested type field must not override the top-level cursor frame type.
    v2.send({ payload: { type: "patch" }, type: "cursor", pad });
    v2.send({ pad });
    v2.send({ type: "patch", elements: [validEl("after-oversize", 1, 1)] });
    expect(await v2.next((m) => m.type === "ack")).toEqual({ type: "ack", seq: 1 });
    expect(v2.messages.filter((m) => (m as AnyMsg).type === "error")).toEqual([]);

    // An oversized v2 patch is rejected with split in receive order.
    v2.send({ type: "patch", elements: [validEl("too-big", 1, 1)], pad });
    expect(await v2.next((m) => m.type === "error")).toEqual({
      type: "error",
      error: "invalid-patch",
      split: true,
    });
    v2.send({ type: "patch", elements: [validEl("still-usable", 1, 1)] });
    expect(await v2.next((m) => m.type === "ack")).toEqual({ type: "ack", seq: 2 });

    const v1 = await openSocket<AnyMsg>(`/api/ws?board=${name}&k=${TEST_EDIT_KEY}`);
    await v1.next((m) => m.type === "init");
    const v1Pad = "y".repeat(MAX_V1_SAVE_BYTES + 100);
    // Oversized v1 ping is ignored; a normal ping still answers.
    v1.send({ type: "ping", pad: v1Pad });
    v1.send({ type: "ping" });
    expect(await v1.next((m) => m.type === "pong")).toEqual({ type: "pong" });
    expect(v1.messages.filter((m) => (m as AnyMsg).type === "error")).toEqual([]);
    // Oversized v1 save is an invalid-patch error.
    v1.send({ type: "save", elements: [], pad: v1Pad });
    expect(await v1.next((m) => m.type === "error")).toEqual({
      type: "error",
      error: "invalid-patch",
    });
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

  it("queues valid then invalid replies in receive order for v1 saves and v2 patches", async () => {
    const name = makeBoardName("reply-order");
    const v2 = await openSocket<AnyMsg>(`/api/ws?board=${name}&v=2&k=${TEST_EDIT_KEY}`);
    await v2.next((m) => m.type === "init");
    v2.send({ type: "patch", elements: [validEl("first", 1, 1)] });
    v2.send({ type: "patch", elements: [validEl("bad-v2", -1, 1)] });
    expect(await v2.next((m) => m.type === "error")).toEqual({
      type: "error",
      error: "invalid-patch",
      invalidIds: ["bad-v2"],
    });
    const v2Types = v2.messages.map((m) =>
      (m as AnyMsg).type === "ack"
        ? `ack:${(m as AnyMsg).seq}`
        : (m as AnyMsg).type === "error"
          ? `error:${(m as AnyMsg).error}`
          : (m as AnyMsg).type,
    );
    expect(v2Types).toContain("ack:1");
    expect(v2Types.indexOf("ack:1")).toBeLessThan(v2Types.indexOf("error:invalid-patch"));
    expect((await sceneOf(name)).elements.map((el: AnyMsg) => el.id)).toEqual(["first"]);

    const v1 = await openSocket<AnyMsg>(`/api/ws?board=${name}&k=${TEST_EDIT_KEY}`);
    await v1.next((m) => m.type === "init");
    v1.send({ type: "save", elements: [validEl("v1-ok", 1, 1)] });
    v1.send({ type: "save", elements: [validEl("v1-bad", -1, 1)] });
    expect(await v1.next((m) => m.type === "error")).toEqual({
      type: "error",
      error: "invalid-patch",
      invalidIds: ["v1-bad"],
    });
    const v1Types = v1.messages.map((m) =>
      (m as AnyMsg).type === "error"
        ? `error:${(m as AnyMsg).error}`
        : (m as AnyMsg).type === "saved"
          ? "saved"
          : (m as AnyMsg).type,
    );
    expect(v1Types.filter((t) => t === "saved")).toHaveLength(1);
    expect(v1Types.indexOf("saved")).toBeLessThan(v1Types.indexOf("error:invalid-patch"));
    const scene = await sceneOf(name);
    expect(scene.elements.map((el: AnyMsg) => el.id)).toEqual(["first", "v1-ok"]);
  });

  it("does not bump seq or rev for a true v1 no-op but applies file and appState changes", async () => {
    const name = makeBoardName("v1-noop");
    const elements = [{ ...validEl("noop-el", 1, 1), type: "rectangle" }];
    const files = {
      f1: { id: "f1", mimeType: "text/plain", dataURL: "data:text/plain,hi", created: 1 },
    };
    const appState = { zoom: { value: 1 }, viewBackgroundColor: "#ffffff" };

    const first = await saveV1(name, { elements, files, appState });
    expect(first.status).toBe(200);
    const rev1 = ((await first.json()) as AnyMsg).rev as string;
    expect(rev1).toMatch(/^\d{16}$/);

    // A legacy client resending the same whole scene is a no-op.
    const second = await saveV1(name, {
      elements: JSON.parse(JSON.stringify(elements)),
      files: JSON.parse(JSON.stringify(files)),
      appState: { ...appState },
    });
    expect(second.status).toBe(200);
    expect(await second.json()).toEqual({ rev: rev1 });

    const v1 = await openSocket<AnyMsg>(`/api/ws?board=${name}&k=${TEST_EDIT_KEY}`);
    await v1.next((m) => m.type === "init");
    v1.send({ type: "save", elements, files });
    expect(await v1.next((m) => m.type === "saved")).toEqual({ type: "saved", rev: rev1 });

    const afterNoops = await openSocket<AnyMsg>(`/api/ws?board=${name}&v=2&k=${TEST_EDIT_KEY}`);
    expect((await afterNoops.next((m) => m.type === "init")).seq).toBe(1);

    // appState-only change still bumps.
    const appOnly = await saveV1(name, { appState: { ...appState, viewBackgroundColor: "#101010" } });
    const rev2 = ((await appOnly.json()) as AnyMsg).rev as string;
    expect(rev2).not.toBe(rev1);

    // file-only content change still bumps; resending it again is a no-op.
    const changedFiles = {
      f1: { ...files.f1, dataURL: "data:text/plain,changed" },
    };
    const fileChanged = await saveV1(name, { files: changedFiles });
    const rev3 = ((await fileChanged.json()) as AnyMsg).rev as string;
    expect(rev3).not.toBe(rev2);
    const fileSame = await saveV1(name, { files: changedFiles });
    expect(await fileSame.json()).toEqual({ rev: rev3 });

    const v2 = await openSocket<AnyMsg>(`/api/ws?board=${name}&v=2&k=${TEST_EDIT_KEY}`);
    expect((await v2.next((m) => m.type === "init")).seq).toBe(3);
    const scene = await sceneOf(name);
    expect(scene).toMatchObject({
      rev: rev3,
      elements: [{ id: "noop-el" }],
      appState: { viewBackgroundColor: "#101010" },
    });
    expect(scene.files.f1.dataURL).toBe("data:text/plain,changed");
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

  it("covers SQL chunk boundaries at 100, 101 and 200 ids", async () => {
    const name = makeBoardName("chunk-boundaries");
    const chunkSizes: number[] = [];
    await runInDurableObject(roomStub(name), async (instance) => {
      const store = (instance as unknown as { store: StoreSpy }).store;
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

    const v2 = await openSocket<AnyMsg>(`/api/ws?board=${name}&v=2&k=${TEST_EDIT_KEY}`);
    await v2.next((m) => m.type === "init");

    const send = async (prefix: string, count: number, seq: number) => {
      chunkSizes.length = 0;
      v2.send({
        type: "patch",
        elements: Array.from({ length: count }, (_, i) => validEl(`${prefix}-${i}`, 1, 1)),
      });
      expect(await v2.next((m) => m.type === "ack")).toEqual({ type: "ack", seq });
      return [...chunkSizes];
    };

    expect(await send("b100", 100, 1)).toEqual([100]);
    expect(await send("b101", 101, 2)).toEqual([100, 1]);
    expect(await send("b200", 200, 3)).toEqual([100, 100]);

    const scene = await sceneOf(name);
    expect(scene.elements).toHaveLength(401);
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

  it("restores a snapshot with duplicate element ids only once", async () => {
    const name = makeBoardName("restore-dups");
    const first = { id: "dup", version: 1, versionNonce: 5, type: "rectangle", text: "first" };
    const second = { id: "dup", version: 1, versionNonce: 6, type: "rectangle", text: "second" };
    const gz = await gzipSnapshot({ elements: [first, second] });
    const snapshotId = await runInDurableObject(roomStub(name), async (instance) => {
      const store = (instance as unknown as {
        store: { insertSnapshot: (at: number, by: string, count: number, gz: Uint8Array) => number };
      }).store;
      return store.insertSnapshot(Date.now(), "Tester", 2, gz);
    });

    const v2 = await openSocket<AnyMsg>(`/api/ws?board=${name}&v=2&k=${TEST_EDIT_KEY}`);
    await v2.next((m) => m.type === "init");
    const restore = await fetchWorker(
      `/api/board/restore?board=${name}&k=${TEST_EDIT_KEY}`,
      jsonRequest("POST", { snapshotId }),
    );
    expect(restore.status).toBe(200);
    await v2.next((m) => m.type === "restored");
    const patch = await v2.next((m) => m.type === "patch" && m.from === "restore");
    expect(patch.elements.map((el: AnyMsg) => el.id)).toEqual(["dup"]);
    const scene = await sceneOf(name);
    expect(scene.elements).toHaveLength(1);
    expect(scene.elements[0]).toMatchObject({ id: "dup", version: 2, text: "first" });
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
