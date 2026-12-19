import {
  env,
  evictAllDurableObjects,
  reset,
  runDurableObjectAlarm,
  runInDurableObject,
} from "cloudflare:test";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  TEST_EDIT_KEY,
  TEST_VIEW_KEY,
  closeAllSockets,
  createBoard,
  fetchWorker,
  invite,
  joinViaInvite,
  jsonRequest,
  makeBoardName,
  makeUser,
  openSocket,
  sessionCookie,
  type TestSocket,
} from "./helpers";

beforeEach(async () => {
  await reset();
});

afterEach(async () => {
  await closeAllSockets();
});

function roomStub(name: string) {
  return env.ROOM.get(env.ROOM.idFromName(name));
}

function textBody(value: string): RequestInit {
  return { method: "PUT", headers: { "content-type": "image/svg+xml" }, body: value };
}

async function signedEditorBoard() {
  const owner = makeUser("owner");
  const editor = makeUser("editor");
  const { name, cookie: ownerCookie } = await createBoard(owner, { title: "Stage 3 Board" });
  const { token } = await invite(owner, name, "editor");
  const editorCookie = await sessionCookie(editor);
  expect((await joinViaInvite(editorCookie, token)).status).toBe(302);
  return { owner, editor, name, ownerCookie, editorCookie };
}

async function signedViewerBoard() {
  const owner = makeUser("owner");
  const viewer = makeUser("viewer");
  const { name, cookie: ownerCookie } = await createBoard(owner, { title: "Stage 3 View Board" });
  const { token } = await invite(owner, name, "viewer");
  const viewerCookie = await sessionCookie(viewer);
  expect((await joinViaInvite(viewerCookie, token)).status).toBe(302);
  return { owner, viewer, name, ownerCookie, viewerCookie };
}

type AnyMsg = Record<string, any>;

describe("v2 presence and cursors", () => {
  it("sends init, peer-join/leave, cursors and idle without exposing emails", async () => {
    const { owner, editor, name, ownerCookie, editorCookie } = await signedEditorBoard();
    const ownerSocket = await openSocket<AnyMsg>(`/api/ws?board=${name}&v=2`, { cookie: ownerCookie });
    const ownerInit = await ownerSocket.next((m) => m.type === "init");
    expect(ownerInit).toMatchObject({
      type: "init",
      v: 2,
      level: "edit",
      seq: 0,
      elements: [],
      fileIds: [],
      appState: { viewBackgroundColor: "#ffffff", zoom: { value: 1 }, scrollX: 0, scrollY: 0 },
      you: {
        id: expect.any(String),
        name: owner.name,
        color: expect.stringMatching(/^#[0-9a-f]{6}$/),
        picture: owner.picture,
        level: "edit",
        guest: false,
      },
      peers: [],
    });
    expect(JSON.stringify(ownerInit)).not.toContain(owner.email);

    const editorSocket = await openSocket<AnyMsg>(`/api/ws?board=${name}&v=2`, { cookie: editorCookie });
    const editorInit = await editorSocket.next((m) => m.type === "init");
    expect(editorInit.peers).toEqual([ownerInit.you]);
    expect(editorInit.you).toMatchObject({ name: editor.name, level: "edit", guest: false });
    const ownerPeerJoin = await ownerSocket.next((m) => m.type === "peer-join");
    expect(ownerPeerJoin).toEqual({ type: "peer-join", peer: editorInit.you });
    expect(JSON.stringify(ownerPeerJoin)).not.toContain(editor.email);

    ownerSocket.send({ type: "cursor", x: 12, y: 34, tool: "pointer", sel: ["shape-1"] });
    const cursor = await editorSocket.next((m) => m.type === "cursor");
    expect(cursor).toEqual({
      type: "cursor",
      id: ownerInit.you.id,
      x: 12,
      y: 34,
      tool: "pointer",
      sel: ["shape-1"],
    });
    expect(JSON.stringify(cursor)).not.toContain(owner.email);

    editorSocket.send({ type: "idle" });
    expect(await ownerSocket.next((m) => m.type === "idle")).toEqual({
      type: "idle",
      id: editorInit.you.id,
    });

    editorSocket.send({ type: "ping" });
    expect(await editorSocket.next((m) => m.type === "pong")).toEqual({ type: "pong" });

    editorSocket.close();
    expect(await ownerSocket.next((m) => m.type === "peer-leave")).toEqual({
      type: "peer-leave",
      id: editorInit.you.id,
    });

    // Key-link visitors are guests and never reveal a raw email either.
    const guest = await openSocket<AnyMsg>(`/api/ws?board=${name}&v=2&k=${TEST_EDIT_KEY}`);
    const guestInit = await guest.next((m) => m.type === "init");
    expect(guestInit.you).toMatchObject({ name: "Guest", level: "edit", guest: true });
    expect(guestInit.you).not.toHaveProperty("picture");
    expect(guestInit.peers).toEqual(expect.arrayContaining([ownerInit.you]));
  });

  it("drops malformed cursor messages and enforces the 25/s cap per socket", async () => {
    const name = makeBoardName("cursor-cap");
    const a = await openSocket<AnyMsg>(`/api/ws?board=${name}&v=2&k=${TEST_EDIT_KEY}`);
    await a.next((m) => m.type === "init");
    const b = await openSocket<AnyMsg>(`/api/ws?board=${name}&v=2&k=${TEST_EDIT_KEY}`);
    await b.next((m) => m.type === "init");
    await a.next((m) => m.type === "peer-join");

    a.send({ type: "cursor", x: "bad", y: 1, tool: "pointer" });
    a.send({ type: "cursor", x: 1, y: 2, tool: "brush" });
    a.send({ type: "cursor", x: 5, y: 6, tool: "laser" });

    // Send a burst in one synchronous turn to exercise the rolling limit.
    for (let i = 0; i < 30; i++) {
      a.send({ type: "cursor", x: i, y: i, tool: "pointer" });
    }
    const laser = await b.next((m) => m.type === "cursor" && m.tool === "laser");
    expect(laser).toMatchObject({ x: 5, y: 6, tool: "laser" });

    // Let delivered messages arrive; the server cap applies even if the test
    // runtime schedules the burst across a boundary.
    await new Promise((resolve) => setTimeout(resolve, 100));
    const cursors = b.messages.filter((m) => (m as AnyMsg).type === "cursor") as AnyMsg[];
    expect(cursors.length).toBeLessThanOrEqual(25);
    expect(cursors.length).toBeGreaterThan(0);
    expect(cursors.some((m) => m.x === "bad" || m.tool === "brush")).toBe(false);
  });
});

describe("v2 merge, ack and persistence", () => {
  it("acks every valid patch, broadcasts only winners, tie-breaks nonce and persists across eviction", async () => {
    const name = makeBoardName("merge-ws");
    const a = await openSocket<AnyMsg>(`/api/ws?board=${name}&v=2&k=${TEST_EDIT_KEY}`);
    const aInit = await a.next((m) => m.type === "init");
    const b = await openSocket<AnyMsg>(`/api/ws?board=${name}&v=2&k=${TEST_EDIT_KEY}`);
    const bInit = await b.next((m) => m.type === "init");
    await a.next((m) => m.type === "peer-join");

    const el1 = { id: "e1", version: 1, versionNonce: 10, type: "rectangle" };
    a.send({ type: "patch", elements: [el1] });
    expect(await a.next((m) => m.type === "ack")).toEqual({ type: "ack", seq: 1 });
    expect(await b.next((m) => m.type === "patch")).toEqual({
      type: "patch",
      seq: 1,
      from: aInit.you.id,
      elements: [el1],
    });

    // Stale patch: acked with the current seq, no bump, no winner and no broadcast.
    b.send({ type: "patch", elements: [{ id: "e1", version: 1, versionNonce: 20, type: "stale" }] });
    expect(await b.next((m) => m.type === "ack")).toEqual({ type: "ack", seq: 1 });

    // Same version with a lower nonce wins the tie-break.
    b.send({ type: "patch", elements: [{ id: "e1", version: 1, versionNonce: 5, type: "tie" }] });
    expect(await b.next((m) => m.type === "ack")).toEqual({ type: "ack", seq: 2 });
    expect(await a.next((m) => m.type === "patch")).toEqual({
      type: "patch",
      seq: 2,
      from: bInit.you.id,
      elements: [{ id: "e1", version: 1, versionNonce: 5, type: "tie" }],
    });
    expect(b.messages.filter((m) => (m as AnyMsg).type === "patch" && (m as AnyMsg).seq === 2)).toEqual([]);

    // A deletion is a normal winning element.
    const tombstone = { id: "e1", version: 2, versionNonce: 99, isDeleted: true };
    a.send({ type: "patch", elements: [tombstone] });
    expect(await a.next((m) => m.type === "ack")).toEqual({ type: "ack", seq: 3 });
    expect(await b.next((m) => m.type === "patch")).toMatchObject({
      seq: 3,
      from: aInit.you.id,
      elements: [tombstone],
    });

    // Empty patch is valid and gets an ack with the current seq.
    a.send({ type: "patch", elements: [] });
    expect(await a.next((m) => m.type === "ack")).toEqual({ type: "ack", seq: 3 });

    await closeAllSockets();
    await evictAllDurableObjects();

    const c = await openSocket<AnyMsg>(`/api/ws?board=${name}&v=2&k=${TEST_EDIT_KEY}`);
    const cInit = await c.next((m) => m.type === "init");
    expect(cInit.seq).toBe(3);
    expect(cInit.elements).toEqual([tombstone]);

    const scene = (await (
      await fetchWorker(`/api/scene?board=${name}&k=${TEST_EDIT_KEY}`)
    ).json()) as AnyMsg;
    expect(scene.elements).toEqual([tombstone]);
    expect(scene.rev).toMatch(/^\d{16}$/);
  });

  it("keeps v1 and v2 sockets in sync and refuses stale v1 saves", async () => {
    const name = makeBoardName("interop");
    const v1 = await openSocket<AnyMsg>(`/api/ws?board=${name}&k=${TEST_EDIT_KEY}`);
    await v1.next((m) => m.type === "init");
    const v2 = await openSocket<AnyMsg>(`/api/ws?board=${name}&v=2&k=${TEST_EDIT_KEY}`);
    const v2Init = await v2.next((m) => m.type === "init");
    expect(v2Init.peers).toEqual([
      expect.objectContaining({ level: "edit", guest: true, name: "Guest" }),
    ]);
    // v1 peer-join is a v2-only presence event; v1 does not receive it.
    expect(v1.messages.filter((m) => (m as AnyMsg).type === "peer-join")).toEqual([]);

    const newer = { id: "shared", version: 5, versionNonce: 50, type: "newer" };
    v2.send({ type: "patch", elements: [newer] });
    expect(await v2.next((m) => m.type === "ack")).toEqual({ type: "ack", seq: 1 });
    expect(await v1.next((m) => m.type === "scene")).toMatchObject({
      type: "scene",
      elements: [newer],
    });

    const stale = { id: "shared", version: 2, versionNonce: 1, type: "stale" };
    const added = { id: "from-v1", version: 1, versionNonce: 1, type: "rectangle" };
    v1.send({ type: "save", elements: [stale, added] });
    const v1Scene = await v1.next((m) => m.type === "scene");
    expect(v1Scene).toMatchObject({
      type: "scene",
      elements: [newer, added],
    });
    expect(await v1.next((m) => m.type === "saved")).toEqual({
      type: "saved",
      rev: (v1Scene as AnyMsg).rev,
    });
    expect(await v2.next((m) => m.type === "patch")).toMatchObject({
      type: "patch",
      seq: 2,
      elements: [added],
    });
    // The stale element never appears in a v2 patch.
    expect(
      v2.messages.filter(
        (m) =>
          (m as AnyMsg).type === "patch" &&
          ((m as AnyMsg).elements as AnyMsg[]).some((el) => el.id === "shared"),
      ),
    ).toHaveLength(0);

    // A stale v1 HTTP save cannot overwrite the newer v2 shape either.
    await fetchWorker(
      `/api/save?board=${name}&k=${TEST_EDIT_KEY}`,
      jsonRequest("POST", { elements: [{ id: "shared", version: 1, versionNonce: 0, type: "http-stale" }] }),
    );
    const scene = (await (
      await fetchWorker(`/api/scene?board=${name}&k=${TEST_EDIT_KEY}`)
    ).json()) as AnyMsg;
    expect(scene.elements).toEqual(expect.arrayContaining([newer, added]));
  });
});

describe("viewer enforcement", () => {
  it("refuses viewer v2 patches and viewer write endpoints while allowing reads", async () => {
    const { owner, name, ownerCookie, viewerCookie } = await signedViewerBoard();
    const element = { id: "owner-shape", version: 1, versionNonce: 1 };
    await fetchWorker(
      `/api/save?board=${name}`,
      jsonRequest("POST", { elements: [element], files: {} }, ownerCookie),
    );
    const fileBody = { mimeType: "image/png", dataURL: "data:image/png;base64,AA==", created: 5 };
    expect(
      (
        await fetchWorker(
          `/api/file?board=${name}&id=f1`,
          jsonRequest("PUT", fileBody, ownerCookie),
        )
      ).status,
    ).toBe(200);
    const safeSvg = '<svg xmlns="http://www.w3.org/2000/svg"><rect width="1" height="1"/></svg>';
    expect(
      (
        await fetchWorker(`/api/board/thumb?board=${name}`, {
          ...textBody(safeSvg),
          headers: { "content-type": "image/svg+xml", Cookie: ownerCookie },
        })
      ).status,
    ).toBe(200);

    const viewerSocket = await openSocket<AnyMsg>(`/api/ws?board=${name}&v=2`, {
      cookie: viewerCookie,
    });
    const init = await viewerSocket.next((m) => m.type === "init");
    expect(init).toMatchObject({ level: "view", elements: [element], fileIds: ["f1"] });

    viewerSocket.send({ type: "patch", elements: [{ id: "hack", version: 9, versionNonce: 0 }] });
    expect(await viewerSocket.next((m) => m.type === "error")).toEqual({
      type: "error",
      error: "read-only",
    });

    // A viewer can still send presence traffic.
    viewerSocket.send({ type: "ping" });
    expect(await viewerSocket.next((m) => m.type === "pong")).toEqual({ type: "pong" });

    const filePut = await fetchWorker(
      `/api/file?board=${name}&id=f2`,
      jsonRequest("PUT", fileBody, viewerCookie),
    );
    expect(filePut.status).toBe(403);
    expect(await filePut.json()).toEqual({ error: "read-only" });

    const thumbPut = await fetchWorker(`/api/board/thumb?board=${name}`, {
      ...textBody(safeSvg),
      headers: { "content-type": "image/svg+xml", Cookie: viewerCookie },
    });
    expect(thumbPut.status).toBe(403);
    expect(await thumbPut.json()).toEqual({ error: "read-only" });

    const restore = await fetchWorker(
      `/api/board/restore?board=${name}`,
      jsonRequest("POST", { snapshotId: 1 }, viewerCookie),
    );
    expect(restore.status).toBe(403);
    expect(await restore.json()).toEqual({ error: "read-only" });

    // Reads work for the viewer.
    expect((await fetchWorker(`/api/scene?board=${name}`, { headers: { Cookie: viewerCookie } })).status).toBe(200);
    const fileGet = await fetchWorker(`/api/file?board=${name}&id=f1`, {
      headers: { Cookie: viewerCookie },
    });
    expect(fileGet.status).toBe(200);
    expect(await fileGet.json()).toEqual(fileBody);
    expect(
      (await fetchWorker(`/api/board/thumb?board=${name}`, { headers: { Cookie: viewerCookie } })).status,
    ).toBe(200);
    expect(
      (await fetchWorker(`/api/board/history?board=${name}`, { headers: { Cookie: viewerCookie } })).status,
    ).toBe(200);

    const scene = (await (
      await fetchWorker(`/api/scene?board=${name}`, { headers: { Cookie: viewerCookie } })
    ).json()) as AnyMsg;
    expect(scene.elements).toEqual([element]);

    // View key is refused writes too.
    const keyPut = await fetchWorker(
      `/api/file?board=${name}&id=f3&k=${TEST_VIEW_KEY}`,
      jsonRequest("PUT", fileBody),
    );
    expect(keyPut.status).toBe(403);
    expect(await keyPut.json()).toEqual({ error: "read-only" });
  });
});

describe("files and thumbnails", () => {
  it("stores exact PUT file JSON, serves it with immutable caching and enforces limits", async () => {
    const name = makeBoardName("files");
    const body = { mimeType: "image/png", dataURL: "data:image/png;base64,AA==", created: 123 };
    expect(
      (
        await fetchWorker(
          `/api/file?board=${name}&id=pic&k=${TEST_EDIT_KEY}`,
          jsonRequest("PUT", body),
        )
      ).status,
    ).toBe(200);

    const got = await fetchWorker(`/api/file?board=${name}&id=pic&k=${TEST_VIEW_KEY}`);
    expect(got.status).toBe(200);
    expect(got.headers.get("cache-control")).toBe("private, max-age=31536000, immutable");
    expect(got.headers.get("content-type")).toBe("application/json; charset=utf-8");
    expect(await got.json()).toEqual(body);

    const missing = await fetchWorker(`/api/file?board=${name}&id=missing&k=${TEST_EDIT_KEY}`);
    expect(missing.status).toBe(404);
    const missingId = await fetchWorker(`/api/file?board=${name}&k=${TEST_EDIT_KEY}`);
    expect(missingId.status).toBe(400);

    const tooBig = {
      mimeType: "application/octet-stream",
      dataURL: "a".repeat(2 * 1024 * 1024 + 10),
      created: 1,
    };
    const big = await fetchWorker(
      `/api/file?board=${name}&id=big&k=${TEST_EDIT_KEY}`,
      jsonRequest("PUT", tooBig),
    );
    expect(big.status).toBe(413);
    expect(await big.json()).toEqual({ error: "file too large" });

    const bad = await fetchWorker(
      `/api/file?board=${name}&id=bad&k=${TEST_EDIT_KEY}`,
      { method: "PUT", body: "not json" },
    );
    expect(bad.status).toBe(400);

    // v2 init lists file ids and v1 scene includes files with ids.
    const v2 = await openSocket<AnyMsg>(`/api/ws?board=${name}&v=2&k=${TEST_EDIT_KEY}`);
    const init = await v2.next((m) => m.type === "init");
    expect(init.fileIds).toEqual(["pic"]);
    const scene = (await (
      await fetchWorker(`/api/scene?board=${name}&k=${TEST_EDIT_KEY}`)
    ).json()) as AnyMsg;
    expect(scene.files).toEqual({ pic: { id: "pic", ...body } });
  });

  it("sanitizes and serves SVG thumbnails with the locked-down CSP", async () => {
    const name = makeBoardName("thumb");
    const base = `/api/board/thumb?board=${name}&k=${TEST_EDIT_KEY}`;
    expect((await fetchWorker(base)).status).toBe(404);

    const safe = '<svg xmlns="http://www.w3.org/2000/svg"><style>rect{fill:red}</style><rect width="10" height="10"/></svg>';
    const put = await fetchWorker(base, textBody(safe));
    expect(put.status).toBe(200);
    const got = await fetchWorker(base);
    expect(got.status).toBe(200);
    expect(got.headers.get("content-type")).toBe("image/svg+xml");
    expect(got.headers.get("content-security-policy")).toBe(
      "default-src 'none'; style-src 'unsafe-inline'; img-src data:",
    );
    expect(await got.text()).toBe(safe);

    for (const bad of [
      "<svg><script>alert(1)</script></svg>",
      '<svg><rect onload="alert(1)"/></svg>',
      '<svg><a href="javascript:alert(1)">x</a></svg>',
      "<svg><foreignObject><div/></foreignObject></svg>",
    ]) {
      const res = await fetchWorker(base, textBody(bad));
      expect(res.status).toBe(400);
      expect(await res.json()).toMatchObject({ error: "unsafe svg" });
    }
    // Rejected uploads do not replace the previous thumbnail.
    expect(await (await fetchWorker(base)).text()).toBe(safe);

    const tooBig = `<svg>${"x".repeat(80 * 1024)}</svg>`;
    const big = await fetchWorker(base, textBody(tooBig));
    expect(big.status).toBe(413);
    expect(await big.json()).toEqual({ error: "thumbnail too large" });
  });
});

describe("history, restore, tombstones and activity", () => {
  it("snapshots on the first change, on alarm, and immediately after 5 minutes", async () => {
    const name = makeBoardName("history");
    const save = (elements: unknown[]) =>
      fetchWorker(
        `/api/save?board=${name}&k=${TEST_EDIT_KEY}`,
        jsonRequest("POST", { elements, files: {} }),
      );

    await save([{ id: "e1", version: 1, versionNonce: 1 }]);
    let history = (await (
      await fetchWorker(`/api/board/history?board=${name}&k=${TEST_EDIT_KEY}`)
    ).json()) as { snapshots: AnyMsg[] };
    expect(history.snapshots).toHaveLength(1);
    expect(history.snapshots[0]).toMatchObject({ by: "Guest", count: 1 });
    const firstId = history.snapshots[0]!.id as number;
    const snapshot = (await (
      await fetchWorker(`/api/board/history/${firstId}?board=${name}&k=${TEST_EDIT_KEY}`)
    ).json()) as AnyMsg;
    expect(snapshot).toMatchObject({ id: firstId, count: 1 });
    expect(snapshot.elements).toEqual([{ id: "e1", version: 1, versionNonce: 1 }]);

    // A second change within five minutes waits for the 30 s alarm.
    await save([
      { id: "e1", version: 1, versionNonce: 1 },
      { id: "e2", version: 1, versionNonce: 1 },
    ]);
    history = (await (
      await fetchWorker(`/api/board/history?board=${name}&k=${TEST_EDIT_KEY}`)
    ).json()) as { snapshots: AnyMsg[] };
    expect(history.snapshots).toHaveLength(1);
    const alarm = await runInDurableObject(roomStub(name), async (_instance, state) => state.storage.getAlarm());
    expect(alarm).toEqual(expect.any(Number));
    expect(alarm! - Date.now()).toBeGreaterThan(20_000);
    expect(alarm! - Date.now()).toBeLessThanOrEqual(30_001);
    expect(await runDurableObjectAlarm(roomStub(name))).toBe(true);
    history = (await (
      await fetchWorker(`/api/board/history?board=${name}&k=${TEST_EDIT_KEY}`)
    ).json()) as { snapshots: AnyMsg[] };
    expect(history.snapshots).toHaveLength(2);
    expect(history.snapshots[0]).toMatchObject({ by: "Guest", count: 2 });

    // Pretend the last snapshot is over five minutes old: the next change snapshots immediately.
    await runInDurableObject(roomStub(name), async (_instance, state) => {
      state.storage.sql.exec(
        "UPDATE kv SET v = ? WHERE k = 'lastSnapAt'",
        String(Date.now() - 6 * 60_000),
      );
    });
    await save([
      { id: "e1", version: 1, versionNonce: 1 },
      { id: "e2", version: 1, versionNonce: 1 },
      { id: "e3", version: 1, versionNonce: 1 },
    ]);
    history = (await (
      await fetchWorker(`/api/board/history?board=${name}&k=${TEST_EDIT_KEY}`)
    ).json()) as { snapshots: AnyMsg[] };
    expect(history.snapshots).toHaveLength(3);
    expect(history.snapshots[0]).toMatchObject({ count: 3 });

    // Missing and invalid snapshots.
    expect(
      (await fetchWorker(`/api/board/history/9999?board=${name}&k=${TEST_EDIT_KEY}`)).status,
    ).toBe(404);
    expect(
      (await fetchWorker(`/api/board/history/nope?board=${name}&k=${TEST_EDIT_KEY}`)).status,
    ).toBe(400);
  });

  it("records the signed-in actor's display name, never their email, in snapshots and activity", async () => {
    const owner = makeUser("historyowner");
    const { name, cookie } = await createBoard(owner, { title: "Activity Board" });
    // Save as the signed-in owner so activity and snapshot by use the display name.
    await fetchWorker(
      `/api/save?board=${name}`,
      {
        ...jsonRequest("POST", { elements: [{ id: "b", version: 1, versionNonce: 1 }] }),
        headers: { "content-type": "application/json", Cookie: cookie },
      },
    );
    const history = (await (
      await fetchWorker(`/api/board/history?board=${name}`, { headers: { Cookie: cookie } })
    ).json()) as { snapshots: AnyMsg[] };
    expect(history.snapshots[0]!.by).toBe(owner.name);
    expect(history.snapshots[0]!.by).not.toContain(owner.email);

    const me = (await (
      await fetchWorker("/api/me", { headers: { Cookie: cookie } })
    ).json()) as AnyMsg;
    const summary = me.boards.find((b: AnyMsg) => b.name === name);
    expect(summary).toMatchObject({
      name,
      lastEditedBy: owner.name,
      lastEditedAt: expect.any(Number),
    });
    expect(summary.lastEditedBy).not.toContain(owner.email);
  });

  it("throttles activity to once a minute and updates lastEditedBy after the minute", async () => {
    const owner = makeUser("activityowner");
    const editor = makeUser("activityeditor");
    const { name, cookie: ownerCookie } = await createBoard(owner, { title: "Touch Board" });
    const { token } = await invite(owner, name, "editor");
    const editorCookie = await sessionCookie(editor);
    await joinViaInvite(editorCookie, token);

    const saveAs = (cookie: string, id: string, version: number) =>
      fetchWorker(
        `/api/save?board=${name}`,
        {
          method: "POST",
          headers: { "content-type": "application/json", Cookie: cookie },
          body: JSON.stringify({ elements: [{ id, version, versionNonce: 1 }] }),
        },
      );

    await saveAs(ownerCookie, "one", 1);
    const me1 = (await (await fetchWorker("/api/me", { headers: { Cookie: ownerCookie } })).json()) as AnyMsg;
    const first = me1.boards.find((b: AnyMsg) => b.name === name);
    expect(first).toMatchObject({ lastEditedBy: owner.name, lastEditedAt: expect.any(Number) });
    const firstAt = first.lastEditedAt as number;

    await new Promise((resolve) => setTimeout(resolve, 5));
    await saveAs(editorCookie, "two", 1);
    const me2 = (await (await fetchWorker("/api/me", { headers: { Cookie: ownerCookie } })).json()) as AnyMsg;
    const second = me2.boards.find((b: AnyMsg) => b.name === name);
    expect(second.lastEditedAt).toBe(firstAt);
    expect(second.lastEditedBy).toBe(owner.name);

    await runInDurableObject(roomStub(name), async (_instance, state) => {
      state.storage.sql.exec("UPDATE kv SET v = '0' WHERE k = 'lastTouchAt'");
    });
    await new Promise((resolve) => setTimeout(resolve, 5));
    await saveAs(editorCookie, "three", 1);
    const me3 = (await (await fetchWorker("/api/me", { headers: { Cookie: ownerCookie } })).json()) as AnyMsg;
    const third = me3.boards.find((b: AnyMsg) => b.name === name);
    expect(third.lastEditedBy).toBe(editor.name);
    expect(third.lastEditedAt).toBeGreaterThan(firstAt);
  });

  it("restores a snapshot with version bumps, tombstones and broadcasts", async () => {
    const name = makeBoardName("restore");
    const save = (elements: unknown[]) =>
      fetchWorker(
        `/api/save?board=${name}&k=${TEST_EDIT_KEY}`,
        jsonRequest("POST", { elements, files: {} }),
      );

    const e1 = { id: "e1", version: 1, versionNonce: 1, type: "rectangle" };
    const e2 = { id: "e2", version: 1, versionNonce: 1, type: "ellipse" };
    await save([e1]);
    const history = (await (
      await fetchWorker(`/api/board/history?board=${name}&k=${TEST_EDIT_KEY}`)
    ).json()) as { snapshots: AnyMsg[] };
    const snapshotId = history.snapshots[0]!.id as number;

    await save([e1, e2]);
    const v2 = await openSocket<AnyMsg>(`/api/ws?board=${name}&v=2&k=${TEST_EDIT_KEY}`);
    await v2.next((m) => m.type === "init");
    const v1 = await openSocket<AnyMsg>(`/api/ws?board=${name}&k=${TEST_EDIT_KEY}`);
    await v1.next((m) => m.type === "init");

    const restore = await fetchWorker(
      `/api/board/restore?board=${name}&k=${TEST_EDIT_KEY}`,
      jsonRequest("POST", { snapshotId }),
    );
    expect(restore.status).toBe(200);
    const restoredBody = (await restore.json()) as AnyMsg;
    expect(restoredBody).toMatchObject({ ok: true, snapshotId, by: "Guest", seq: expect.any(Number) });

    const restoredMsg = await v2.next((m) => m.type === "restored");
    expect(restoredMsg).toEqual({
      type: "restored",
      seq: restoredBody.seq,
      snapshotId,
      by: "Guest",
    });
    const patchMsg = await v2.next((m) => m.type === "patch");
    expect(patchMsg.seq).toBe(restoredBody.seq);
    const winners = patchMsg.elements as AnyMsg[];
    const restoredE1 = winners.find((el) => el.id === "e1")!;
    const deletedE2 = winners.find((el) => el.id === "e2")!;
    expect(restoredE1).toMatchObject({ id: "e1", version: 2, type: "rectangle" });
    expect(restoredE1.isDeleted).not.toBe(true);
    expect(restoredE1.versionNonce).not.toBe(1);
    expect(deletedE2).toMatchObject({ id: "e2", version: 2, isDeleted: true });
    expect(deletedE2.versionNonce).not.toBe(1);

    const v1Scene = await v1.next((m) => m.type === "scene");
    expect(v1Scene).toMatchObject({
      type: "scene",
      elements: [
        expect.objectContaining({ id: "e1", version: 2 }),
        expect.objectContaining({ id: "e2", version: 2, isDeleted: true }),
      ],
    });

    const scene = (await (
      await fetchWorker(`/api/scene?board=${name}&k=${TEST_EDIT_KEY}`)
    ).json()) as AnyMsg;
    expect(scene.elements).toEqual([
      expect.objectContaining({ id: "e1", version: 2 }),
      expect.objectContaining({ id: "e2", version: 2, isDeleted: true }),
    ]);

    // Restore snapshots the current state first, creating an undo snapshot.
    const after = (await (
      await fetchWorker(`/api/board/history?board=${name}&k=${TEST_EDIT_KEY}`)
    ).json()) as { snapshots: AnyMsg[] };
    expect(after.snapshots[0]!.id).toBe(restoredBody.undoSnapshotId);
    expect(after.snapshots[0]!.id).not.toBe(snapshotId);
    expect(after.snapshots[0]!.count).toBe(2);
    const undo = (await (
      await fetchWorker(
        `/api/board/history/${after.snapshots[0]!.id}?board=${name}&k=${TEST_EDIT_KEY}`,
      )
    ).json()) as AnyMsg;
    expect(undo.elements.map((el: AnyMsg) => el.id)).toEqual(["e1", "e2"]);

    expect(
      (
        await fetchWorker(
          `/api/board/restore?board=${name}&k=${TEST_EDIT_KEY}`,
          jsonRequest("POST", { snapshotId: 9999 }),
        )
      ).status,
    ).toBe(404);
    expect(
      (
        await fetchWorker(
          `/api/board/restore?board=${name}&k=${TEST_EDIT_KEY}`,
          jsonRequest("POST", {}),
        )
      ).status,
    ).toBe(400);
  });

  it("purges tombstones older than 7 days during the alarm and keeps 50 snapshots", async () => {
    const name = makeBoardName("purge");
    const save = (elements: unknown[]) =>
      fetchWorker(
        `/api/save?board=${name}&k=${TEST_EDIT_KEY}`,
        jsonRequest("POST", { elements, files: {} }),
      );
    await save([
      { id: "live", version: 1, versionNonce: 1 },
      { id: "old-dead", version: 2, versionNonce: 1, isDeleted: true },
    ]);
    await runInDurableObject(roomStub(name), async (_instance, state) => {
      const old = Date.now() - 8 * 24 * 60 * 60_000;
      state.storage.sql.exec("UPDATE el SET at = ? WHERE id = 'old-dead'", old);
      // Seed extra snapshots to exercise the 50-row cap on the next insert.
      for (let i = 0; i < 55; i++) {
        state.storage.sql.exec(
          "INSERT INTO snap (at, by, count, gz) VALUES (?, ?, ?, ?)",
          1_000 + i,
          "Guest",
          0,
          new ArrayBuffer(0),
        );
      }
      state.storage.sql.exec(
        "UPDATE kv SET v = ? WHERE k = 'lastSnapAt'",
        String(Date.now() - 6 * 60_000),
      );
    });

    // Next save inserts a snapshot and trims to 50; then the alarm purges the old tombstone.
    await save([
      { id: "live", version: 1, versionNonce: 1 },
      { id: "old-dead", version: 2, versionNonce: 1, isDeleted: true },
      { id: "new", version: 1, versionNonce: 1 },
    ]);
    const history = (await (
      await fetchWorker(`/api/board/history?board=${name}&k=${TEST_EDIT_KEY}`)
    ).json()) as { snapshots: AnyMsg[] };
    expect(history.snapshots).toHaveLength(50);

    expect(await runDurableObjectAlarm(roomStub(name))).toBe(true);
    const scene = (await (
      await fetchWorker(`/api/scene?board=${name}&k=${TEST_EDIT_KEY}`)
    ).json()) as AnyMsg;
    expect(scene.elements.map((el: AnyMsg) => el.id)).toEqual(["live", "new"]);
  });
});

describe("migration and live counts", () => {
  it("imports legacy doc idempotently and keeps the legacy doc for rollback", async () => {
    const name = makeBoardName("migrate");
    const legacyElement = { id: "legacy", version: 1, versionNonce: 7, type: "rectangle" };
    const legacyDoc = {
      rev: "legacy-rev",
      elements: [legacyElement],
      files: { old: { id: "old", mimeType: "text/plain", dataURL: "data:text/plain,x", created: 1 } },
      appState: { viewBackgroundColor: "#123456", zoom: { value: 2 }, scrollX: 1, scrollY: 2 },
    };
    await runInDurableObject(roomStub(name), async (_instance, state) => {
      await state.storage.put("doc", legacyDoc);
    });

    expect(await (await fetchWorker(`/api/scene?board=${name}&k=${TEST_EDIT_KEY}`)).json()).toEqual(
      legacyDoc,
    );
    await evictAllDurableObjects();
    expect(await (await fetchWorker(`/api/scene?board=${name}&k=${TEST_EDIT_KEY}`)).json()).toEqual(
      legacyDoc,
    );

    // Remove migrated and run the import again against the already-filled tables.
    await runInDurableObject(roomStub(name), async (_instance, state) => {
      state.storage.sql.exec("DELETE FROM kv WHERE k = 'migrated'");
    });
    expect(await (await fetchWorker(`/api/scene?board=${name}&k=${TEST_EDIT_KEY}`)).json()).toEqual(
      legacyDoc,
    );

    const stored = await runInDurableObject(roomStub(name), async (_instance, state) => {
      const doc = await state.storage.get("doc");
      const elements = state.storage.sql
        .exec<{ id: string }>("SELECT id FROM el")
        .toArray()
        .map((r) => r.id);
      const files = state.storage.sql
        .exec<{ id: string }>("SELECT id FROM file")
        .toArray()
        .map((r) => r.id);
      const migrated = state.storage.sql
        .exec<{ v: string }>("SELECT v FROM kv WHERE k = 'migrated'")
        .toArray()[0]?.v;
      return { doc, elements, files, migrated };
    });
    expect(stored.doc).toEqual(legacyDoc);
    expect(stored.elements).toEqual(["legacy"]);
    expect(stored.files).toEqual(["old"]);
    expect(stored.migrated).toBe("1");
  });

  it("keeps socket attachments and peer presence across Durable Object eviction", async () => {
    const name = makeBoardName("hiber");
    const first = await openSocket<AnyMsg>(`/api/ws?board=${name}&v=2&k=${TEST_EDIT_KEY}`);
    const firstInit = await first.next((m) => m.type === "init");

    await evictAllDurableObjects();

    const second = await openSocket<AnyMsg>(`/api/ws?board=${name}&v=2&k=${TEST_EDIT_KEY}`);
    const secondInit = await second.next((m) => m.type === "init");
    expect(secondInit.peers).toEqual([firstInit.you]);
    expect(await first.next((m) => m.type === "peer-join")).toEqual({
      type: "peer-join",
      peer: secondInit.you,
    });

    // The hibernated socket still receives broadcasts after the room wakes up.
    second.send({ type: "patch", elements: [{ id: "after-evict", version: 1, versionNonce: 1 }] });
    expect(await second.next((m) => m.type === "ack")).toEqual({ type: "ack", seq: 1 });
    expect(await first.next((m) => m.type === "patch")).toMatchObject({
      type: "patch",
      seq: 1,
      from: secondInit.you.id,
      elements: [{ id: "after-evict", version: 1, versionNonce: 1 }],
    });
  });

  it("reports live peer counts per board in parallel and includes zeroes", async () => {
    const owner = makeUser("liveowner");
    const other = makeUser("liveother");
    const first = await createBoard(owner, { name: makeBoardName("live-a") });
    const second = await createBoard(owner, { name: makeBoardName("live-b") });
    const outsider = await createBoard(other, { name: makeBoardName("live-other") });

    const ownerSocket = await openSocket<AnyMsg>(`/api/ws?board=${first.name}&v=2`, {
      cookie: first.cookie,
    });
    await ownerSocket.next((m) => m.type === "init");
    const guestSocket = await openSocket<AnyMsg>(`/api/ws?board=${first.name}&k=${TEST_EDIT_KEY}`);
    await guestSocket.next((m) => m.type === "init");
    const outsiderSocket = await openSocket<AnyMsg>(`/api/ws?board=${outsider.name}&v=2`, {
      cookie: outsider.cookie,
    });
    await outsiderSocket.next((m) => m.type === "init");

    const res = await fetchWorker("/api/boards/live", { headers: { Cookie: first.cookie } });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ [first.name]: 2, [second.name]: 0 });
    expect((await fetchWorker("/api/boards/live")).status).toBe(200);
    expect(await (await fetchWorker("/api/boards/live")).json()).toEqual({});
  });
});
