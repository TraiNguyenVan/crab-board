import { reset } from "cloudflare:test";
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
} from "./helpers";

beforeEach(async () => {
  await reset();
});

afterEach(async () => {
  await closeAllSockets();
});

describe("legacy v1 websockets", () => {
  it("gives editor and viewer sockets their init state, fan-out and read-only error", async () => {
    const name = makeBoardName("ws");
    const editor = await openSocket(`/api/ws?board=${name}&k=${TEST_EDIT_KEY}`);
    const editorInit = await editor.next((m) => m.type === "init");
    expect(editorInit).toEqual({
      type: "init",
      level: "edit",
      rev: "0",
      elements: [],
      files: {},
      appState: {
        viewBackgroundColor: "#ffffff",
        zoom: { value: 1 },
        scrollX: 0,
        scrollY: 0,
      },
    });

    const viewer = await openSocket(`/api/ws?board=${name}&k=${TEST_VIEW_KEY}`);
    const viewerInit = await viewer.next((m) => m.type === "init");
    expect(viewerInit).toMatchObject({ type: "init", level: "view", rev: "0", elements: [], files: {} });

    editor.send({ type: "ping" });
    expect(await editor.next()).toEqual({ type: "pong" });
    viewer.send({ type: "ping" });
    expect(await viewer.next()).toEqual({ type: "pong" });

    // Unknown and malformed messages are ignored.
    editor.ws.send("not json");
    editor.send({ type: "unknown" });
    editor.send({ type: "ping" });
    expect(await editor.next()).toEqual({ type: "pong" });

    const before = await (await fetchWorker(`/api/scene?board=${name}&k=${TEST_EDIT_KEY}`)).json();
    viewer.send({
      type: "save",
      elements: [{ id: "hack", version: 1, versionNonce: 1 }],
    });
    expect(await viewer.next()).toEqual({ type: "error", error: "read-only" });
    const after = await (await fetchWorker(`/api/scene?board=${name}&k=${TEST_EDIT_KEY}`)).json();
    expect(after).toEqual(before);

    const element = { id: "ws-el", version: 3, versionNonce: 99, type: "ellipse" };
    const files = {
      f1: { id: "f1", mimeType: "image/png", dataURL: "data:image/png;base64,AA==", created: 123 },
    };
    editor.send({
      type: "save",
      elements: [element],
      files,
      appState: { viewBackgroundColor: "#abcdef", zoom: 2, scrollX: 10, scrollY: 5 },
    });

    const editorScene = await editor.next((m) => m.type === "scene");
    expect(editorScene).toMatchObject({
      type: "scene",
      rev: expect.any(String),
      elements: [element],
      files,
    });
    const saved = await editor.next((m) => m.type === "saved");
    expect(saved).toEqual({ type: "saved", rev: (editorScene as { rev: string }).rev });
    const viewerScene = await viewer.next((m) => m.type === "scene");
    expect(viewerScene).toEqual(editorScene);

    const scene = await fetchWorker(`/api/scene?board=${name}&k=${TEST_EDIT_KEY}`);
    expect(await scene.json()).toMatchObject({
      rev: (editorScene as { rev: string }).rev,
      elements: [element],
      files,
      appState: {
        viewBackgroundColor: "#abcdef",
        zoom: { value: 2 },
        scrollX: 10,
        scrollY: 5,
      },
    });
  });

  it("authorizes signed-in editor and viewer sockets by membership role", async () => {
    const owner = makeUser("wsowner");
    const editor = makeUser("wseditor");
    const viewer = makeUser("wsviewer");
    const { name } = await createBoard(owner);

    const { token: editorToken } = await invite(owner, name, "editor");
    const editorCookie = await sessionCookie(editor);
    expect((await joinViaInvite(editorCookie, editorToken)).status).toBe(302);

    const { token: viewerToken } = await invite(owner, name, "viewer");
    const viewerCookie = await sessionCookie(viewer);
    expect((await joinViaInvite(viewerCookie, viewerToken)).status).toBe(302);

    const editorSocket = await openSocket(`/api/ws?board=${name}`, { cookie: editorCookie });
    expect(await editorSocket.next((m) => m.type === "init")).toMatchObject({ level: "edit" });

    const viewerSocket = await openSocket(`/api/ws?board=${name}`, { cookie: viewerCookie });
    expect(await viewerSocket.next((m) => m.type === "init")).toMatchObject({ level: "view" });

    viewerSocket.send({ type: "save", elements: [{ id: "nope", version: 1, versionNonce: 1 }] });
    expect(await viewerSocket.next()).toEqual({ type: "error", error: "read-only" });

    editorSocket.send({ type: "save", elements: [{ id: "signed-el", version: 2, versionNonce: 4 }] });
    const sceneOnEditor = await editorSocket.next((m) => m.type === "scene");
    expect(sceneOnEditor).toMatchObject({
      type: "scene",
      elements: [{ id: "signed-el", version: 2, versionNonce: 4 }],
    });
    expect(await editorSocket.next((m) => m.type === "saved")).toMatchObject({ type: "saved" });
    expect(await viewerSocket.next((m) => m.type === "scene")).toEqual(sceneOnEditor);
  });

  it("sends deleted and closes open sockets with 4404 when the board is deleted", async () => {
    const owner = makeUser("delwsowner");
    const { name, cookie } = await createBoard(owner);
    const editorSocket = await openSocket(`/api/ws?board=${name}&k=${TEST_EDIT_KEY}`);
    expect(await editorSocket.next((m) => m.type === "init")).toMatchObject({ type: "init", level: "edit" });

    const deleteRes = await fetchWorker(`/api/board/delete?board=${name}`, jsonRequest("POST", { confirm: name }, cookie));
    expect(deleteRes.status).toBe(200);
    expect(await editorSocket.next((m) => m.type === "deleted")).toEqual({ type: "deleted" });
    await expect(editorSocket.closed).resolves.toMatchObject({ code: 4404, reason: "board deleted" });

    const scene = await fetchWorker(`/api/scene?board=${name}&k=${TEST_EDIT_KEY}`);
    expect(await scene.json()).toEqual({
      rev: "0",
      elements: [],
      files: {},
      appState: { viewBackgroundColor: "#ffffff", zoom: { value: 1 }, scrollX: 0, scrollY: 0 },
    });
  });

  it("returns the persisted scene to a new socket after the room is evicted", async () => {
    const name = makeBoardName("ws-persist");
    const element = { id: "persisted-ws-el", version: 5, versionNonce: 7 };
    const save = await fetchWorker(
      `/api/save?board=${name}&k=${TEST_EDIT_KEY}`,
      jsonRequest("POST", { elements: [element], files: {} }),
    );
    expect(save.status).toBe(200);
    const { rev } = (await save.json()) as { rev: string };

    const { evictAllDurableObjects } = await import("cloudflare:test");
    await evictAllDurableObjects();

    const socket = await openSocket(`/api/ws?board=${name}&k=${TEST_EDIT_KEY}`);
    expect(await socket.next((m) => m.type === "init")).toMatchObject({
      type: "init",
      level: "edit",
      rev,
      elements: [element],
      files: {},
    });
  });
});
