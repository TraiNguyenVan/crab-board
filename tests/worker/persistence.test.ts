import { env, evictAllDurableObjects, reset, runInDurableObject } from "cloudflare:test";
import { beforeEach, describe, expect, it } from "vitest";
import {
  TEST_EDIT_KEY,
  createBoard,
  fetchWorker,
  invite,
  joinViaInvite,
  jsonRequest,
  makeBoardName,
  makeUser,
  rememberUser,
  sessionCookie,
} from "./helpers";

beforeEach(async () => {
  await reset();
});

function roomStub(name: string) {
  return env.ROOM.get(env.ROOM.idFromName(name));
}

function registryStub() {
  return env.REGISTRY.get(env.REGISTRY.idFromName("global"));
}

describe("scene persistence", () => {
  it("returns the default scene and normalizes saved appState on read", async () => {
    const name = makeBoardName("norm");
    const initial = await fetchWorker(`/api/scene?board=${name}&k=${TEST_EDIT_KEY}`);
    expect(await initial.json()).toEqual({
      rev: "0",
      elements: [],
      files: {},
      appState: { viewBackgroundColor: "#ffffff", zoom: { value: 1 }, scrollX: 0, scrollY: 0 },
    });

    const saved = await fetchWorker(
      `/api/save?board=${name}&k=${TEST_EDIT_KEY}`,
      jsonRequest("POST", {
        elements: [{ id: "e1", version: 1, versionNonce: 2 }],
        files: { f1: { id: "f1", mimeType: "text/plain", dataURL: "data:text/plain,hi", created: 1 } },
        appState: { zoom: 2.5, scrollX: "bad", scrollY: 7, viewBackgroundColor: "#101010", custom: true },
      }),
    );
    expect(saved.status).toBe(200);
    const { rev } = (await saved.json()) as { rev: string };
    expect(rev).toMatch(/^\d{16}$/);

    const scene = await fetchWorker(`/api/scene?board=${name}&k=${TEST_EDIT_KEY}`);
    expect(await scene.json()).toEqual({
      rev,
      elements: [{ id: "e1", version: 1, versionNonce: 2 }],
      files: { f1: { id: "f1", mimeType: "text/plain", dataURL: "data:text/plain,hi", created: 1 } },
      appState: {
        zoom: { value: 2.5 },
        scrollX: 0,
        scrollY: 7,
        viewBackgroundColor: "#101010",
        custom: true,
      },
    });

    const saved2 = await fetchWorker(
      `/api/save?board=${name}&k=${TEST_EDIT_KEY}`,
      jsonRequest("POST", { elements: [], files: {}, appState: { zoom: { value: 3 }, scrollX: 4, scrollY: 5 } }),
    );
    expect(saved2.status).toBe(200);
    const scene2 = await fetchWorker(`/api/scene?board=${name}&k=${TEST_EDIT_KEY}`);
    expect(await scene2.json()).toMatchObject({
      appState: { zoom: { value: 3 }, scrollX: 4, scrollY: 5, viewBackgroundColor: "#ffffff" },
    });
  });

  it("persists scene and registry data across Durable Object eviction", async () => {
    const owner = makeUser("persistowner");
    const editor = makeUser("persisteditor");
    const cookie = await rememberUser(owner);
    const { name } = await createBoard(owner, { title: "Persisted Board" });
    const element = { id: "persist-el", version: 4, versionNonce: 8 };
    const save = await fetchWorker(
      `/api/save?board=${name}&k=${TEST_EDIT_KEY}`,
      jsonRequest("POST", { elements: [element], files: {}, appState: { zoom: { value: 1.5 } } }),
    );
    const { rev } = (await save.json()) as { rev: string };
    const { token } = await invite(owner, name, "editor");
    const editorCookie = await sessionCookie(editor);
    await joinViaInvite(editorCookie, token);

    await evictAllDurableObjects();

    const scene = await fetchWorker(`/api/scene?board=${name}&k=${TEST_EDIT_KEY}`);
    expect(await scene.json()).toMatchObject({
      rev,
      elements: [element],
      appState: { zoom: { value: 1.5 } },
    });

    const meta = await fetchWorker(`/api/board/meta?board=${name}`, { headers: { Cookie: cookie } });
    expect(meta.status).toBe(200);
    expect(await meta.json()).toMatchObject({
      board: name,
      title: "Persisted Board",
      owner: owner.email,
      role: "owner",
      members: expect.arrayContaining([
        expect.objectContaining({ email: owner.email, role: "owner" }),
        expect.objectContaining({ email: editor.email, role: "editor" }),
      ]),
    });
    const me = await fetchWorker("/api/me", { headers: { Cookie: cookie } });
    expect(await me.json()).toMatchObject({ owned: 1, cap: 5 });
  });

  it("imports legacy room storage from doc into SQLite once and keeps doc untouched", async () => {
    const name = makeBoardName("legacyroom");
    const legacyElement = { id: "legacy-el", version: 1, versionNonce: 1 };
    const legacyDoc = {
      rev: "legacy-rev",
      elements: [legacyElement],
      files: { old: { id: "old", mimeType: "text/plain", dataURL: "data:text/plain,x", created: 1 } },
      appState: { viewBackgroundColor: "#123456", zoom: { value: 2 }, scrollX: 1, scrollY: 2 },
    };
    await runInDurableObject(roomStub(name), async (_instance, state) => {
      await state.storage.put("doc", legacyDoc);
    });

    const scene = await fetchWorker(`/api/scene?board=${name}&k=${TEST_EDIT_KEY}`);
    expect(await scene.json()).toEqual(legacyDoc);

    const save = await fetchWorker(
      `/api/save?board=${name}&k=${TEST_EDIT_KEY}`,
      jsonRequest("POST", { elements: [{ id: "new-el", version: 2, versionNonce: 2 }] }),
    );
    const { rev } = (await save.json()) as { rev: string };
    expect(rev).not.toBe("legacy-rev");
    expect(rev).toMatch(/^\d{16}$/);

    const stored = await runInDurableObject(roomStub(name), async (_instance, state) => {
      const doc = await state.storage.get("doc");
      const keys = [...(await state.storage.list()).keys()];
      const elements = state.storage.sql
        .exec<{ id: string }>("SELECT id FROM el ORDER BY rowid")
        .toArray()
        .map((row) => row.id);
      const files = state.storage.sql
        .exec<{ id: string }>("SELECT id FROM file ORDER BY rowid")
        .toArray()
        .map((row) => row.id);
      const migrated = state.storage.sql
        .exec<{ v: string }>("SELECT v FROM kv WHERE k = 'migrated'")
        .toArray()[0]?.v;
      return { doc, keys, elements, files, migrated };
    });
    // Stage 3 keeps the legacy KV doc for rollback and merges v1 saves into
    // the SQLite tables instead of replacing the old document.
    expect(stored.doc).toEqual(legacyDoc);
    expect(stored.keys).toEqual(expect.arrayContaining(["doc"]));
    expect(stored.keys).not.toEqual(expect.arrayContaining(["snap:legacy-rev"]));
    expect(stored.elements).toEqual(["legacy-el", "new-el"]);
    expect(stored.files).toEqual(["old"]);
    expect(stored.migrated).toBe("1");

    // Wipe removes both the current doc and snapshots.
    const owner = makeUser("wipeowner");
    const { name: wipeName } = await createBoard(owner);
    await fetchWorker(
      `/api/save?board=${wipeName}&k=${TEST_EDIT_KEY}`,
      jsonRequest("POST", { elements: [{ id: "old", version: 1, versionNonce: 1 }] }),
    );
    const deleteCookie = await sessionCookie(owner);
    const del = await fetchWorker(
      `/api/board/delete?board=${wipeName}`,
      jsonRequest("POST", { confirm: wipeName }, deleteCookie),
    );
    expect(del.status).toBe(200);
    const keysAfter = await runInDurableObject(roomStub(wipeName), async (_instance, state) => {
      return [...(await state.storage.list()).keys()];
    });
    expect(keysAfter).toEqual([]);
  });

  it("reads legacy Registry storage keys for boards, users and profiles", async () => {
    const ownerEmail = `legacy-owner-${crypto.randomUUID().slice(0, 6)}@example.com`;
    const name = makeBoardName("legacyreg");
    await runInDurableObject(registryStub(), async (_instance, state) => {
      await state.storage.put(`board:${name}`, {
        name,
        title: "Legacy Registry Board",
        owner: ownerEmail,
        members: { [ownerEmail]: "owner" },
        createdAt: 100,
        updatedAt: 200,
      });
      await state.storage.put("user:sub-legacy", {
        sub: "sub-legacy",
        email: ownerEmail,
        name: "Legacy Owner",
        picture: "https://example.com/legacy.png",
        first: 1,
        last: 2,
      });
      await state.storage.put(`email:${ownerEmail}`, "sub-legacy");
    });
    const owner = { sub: "sub-legacy", email: ownerEmail, name: "Legacy Owner", picture: "https://example.com/legacy.png" };
    const cookie = await sessionCookie(owner);
    const meta = await fetchWorker(`/api/board/meta?board=${name}`, { headers: { Cookie: cookie } });
    expect(meta.status).toBe(200);
    expect(await meta.json()).toEqual({
      board: name,
      title: "Legacy Registry Board",
      owner: ownerEmail,
      role: "owner",
      level: "edit",
      canShare: true,
      canManage: true,
      signedIn: true,
      members: [
        {
          email: ownerEmail,
          role: "owner",
          name: "Legacy Owner",
          picture: "https://example.com/legacy.png",
        },
      ],
    });
  });
});
