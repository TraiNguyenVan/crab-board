import { reset } from "cloudflare:test";
import { beforeEach, describe, expect, it } from "vitest";
import {
  TEST_EDIT_KEY,
  TEST_VIEW_KEY,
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

describe("README access matrix", () => {
  it("denies missing credentials", async () => {
    const name = makeBoardName();
    const scene = await fetchWorker(`/api/scene?board=${name}`);
    expect(scene.status).toBe(401);
    expect(await scene.json()).toEqual({ error: "denied" });

    const save = await fetchWorker(`/api/save?board=${name}`, jsonRequest("POST", { elements: [] }));
    expect(save.status).toBe(401);
    expect(await save.json()).toEqual({ error: "denied" });

    const meta = await fetchWorker(`/api/board/meta?board=${name}`);
    expect(meta.status).toBe(403);
    expect(await meta.json()).toEqual({ error: "no access" });
  });

  it("edit key can read and write but cannot share", async () => {
    const name = makeBoardName();
    const scene = await fetchWorker(`/api/scene?board=${name}&k=${TEST_EDIT_KEY}`);
    expect(scene.status).toBe(200);
    expect(scene.headers.get("content-type")).toBe("application/json; charset=utf-8");
    expect(scene.headers.get("cache-control")).toBe("no-store");
    expect(await scene.json()).toEqual({
      rev: "0",
      elements: [],
      files: {},
      appState: { viewBackgroundColor: "#ffffff", zoom: { value: 1 }, scrollX: 0, scrollY: 0 },
    });

    const element = { id: "key-el", version: 1, versionNonce: 1, type: "rectangle" };
    const save = await fetchWorker(
      `/api/save?board=${name}&k=${TEST_EDIT_KEY}`,
      jsonRequest("POST", { elements: [element], files: {} }),
    );
    expect(save.status).toBe(200);
    expect(await save.json()).toEqual({ rev: expect.any(String) });

    const after = await fetchWorker(`/api/scene?board=${name}&k=${TEST_EDIT_KEY}`);
    expect(await after.json()).toMatchObject({ elements: [element], files: {} });

    const meta = await fetchWorker(`/api/board/meta?board=${name}&k=${TEST_EDIT_KEY}`);
    expect(meta.status).toBe(200);
    expect(await meta.json()).toEqual({
      board: name,
      title: name,
      owner: null,
      role: null,
      level: "edit",
      canShare: false,
      canManage: false,
      signedIn: false,
      members: [],
    });

    // Share/manage endpoints need a signed-in owner; a key is not a session.
    const inviteRes = await fetchWorker(
      `/api/board/invite?board=${name}&k=${TEST_EDIT_KEY}`,
      jsonRequest("POST", { role: "viewer" }),
    );
    expect(inviteRes.status).toBe(401);
    expect(await inviteRes.json()).toEqual({ error: "sign in first" });

    const memberRes = await fetchWorker(
      `/api/board/member?board=${name}&k=${TEST_EDIT_KEY}`,
      jsonRequest("POST", { email: "x@example.com", role: "viewer" }),
    );
    expect(memberRes.status).toBe(401);
    expect(await memberRes.json()).toEqual({ error: "sign in first" });

    const renameRes = await fetchWorker(
      `/api/board/rename?board=${name}&k=${TEST_EDIT_KEY}`,
      jsonRequest("POST", { title: "new" }),
    );
    expect(renameRes.status).toBe(403);
    expect(await renameRes.json()).toEqual({ error: "only the owner can rename" });

    const deleteRes = await fetchWorker(
      `/api/board/delete?board=${name}&k=${TEST_EDIT_KEY}`,
      jsonRequest("POST", { confirm: name }),
    );
    expect(deleteRes.status).toBe(403);
    expect(await deleteRes.json()).toEqual({ error: "only the owner can delete a board" });
  });

  it("view key can read only and cannot write, share or manage", async () => {
    const name = makeBoardName();
    const element = { id: "view-el", version: 1, versionNonce: 1 };
    await fetchWorker(`/api/save?board=${name}&k=${TEST_EDIT_KEY}`, jsonRequest("POST", { elements: [element] }));

    const scene = await fetchWorker(`/api/scene?board=${name}&k=${TEST_VIEW_KEY}`);
    expect(scene.status).toBe(200);
    expect(await scene.json()).toMatchObject({ elements: [element] });

    const save = await fetchWorker(
      `/api/save?board=${name}&k=${TEST_VIEW_KEY}`,
      jsonRequest("POST", { elements: [{ id: "hacked", version: 99, versionNonce: 0 }] }),
    );
    expect(save.status).toBe(403);
    expect(await save.json()).toEqual({ error: "read-only" });

    const unchanged = await fetchWorker(`/api/scene?board=${name}&k=${TEST_EDIT_KEY}`);
    expect(await unchanged.json()).toMatchObject({ elements: [element] });

    const meta = await fetchWorker(`/api/board/meta?board=${name}&k=${TEST_VIEW_KEY}`);
    expect(meta.status).toBe(200);
    expect(await meta.json()).toEqual({
      board: name,
      title: name,
      owner: null,
      role: null,
      level: "view",
      canShare: false,
      canManage: false,
      signedIn: false,
      members: [],
    });

    for (const [path, body, status, error] of [
      ["/api/board/invite", { role: "viewer" }, 401, "sign in first"],
      ["/api/board/member", { email: "x@example.com", role: "viewer" }, 401, "sign in first"],
      ["/api/board/rename", { title: "nope" }, 403, "only the owner can rename"],
      ["/api/board/delete", { confirm: name }, 403, "only the owner can delete a board"],
    ] as const) {
      const res = await fetchWorker(
        `${path}?board=${name}&k=${TEST_VIEW_KEY}`,
        jsonRequest("POST", body),
      );
      expect(res.status).toBe(status);
      expect(await res.json()).toEqual({ error });
    }
  });

  it("owner can read, write, share and manage", async () => {
    const owner = makeUser("owner");
    const name = makeBoardName();
    const cookie = await rememberUser(owner);
    await createBoard(owner, { name, title: "Owner Board" });

    const meta = await fetchWorker(`/api/board/meta?board=${name}`, { headers: { Cookie: cookie } });
    expect(meta.status).toBe(200);
    const metaBody = (await meta.json()) as Record<string, unknown>;
    expect(metaBody).toMatchObject({
      board: name,
      title: "Owner Board",
      owner: owner.email,
      role: "owner",
      level: "edit",
      canShare: true,
      canManage: true,
      signedIn: true,
    });
    expect(metaBody.members).toContainEqual({
      email: owner.email.toLowerCase(),
      role: "owner",
      name: owner.name,
      picture: owner.picture,
    });

    const element = { id: "owner-el", version: 1, versionNonce: 1 };
    const save = await fetchWorker(`/api/save?board=${name}`, {
      ...jsonRequest("POST", { elements: [element], files: {} }),
      headers: { "content-type": "application/json", Cookie: cookie },
    });
    expect(save.status).toBe(200);

    const scene = await fetchWorker(`/api/scene?board=${name}`, { headers: { Cookie: cookie } });
    expect(scene.status).toBe(200);
    expect(await scene.json()).toMatchObject({ elements: [element] });

    const rename = await fetchWorker(`/api/board/rename?board=${name}`, jsonRequest("POST", { title: "Renamed" }, cookie));
    expect(rename.status).toBe(200);
    expect(await rename.json()).toEqual({ ok: true, title: "Renamed" });

    const inviteRes = await fetchWorker(`/api/board/invite?board=${name}`, jsonRequest("POST", { role: "editor" }, cookie));
    expect(inviteRes.status).toBe(200);
    expect(await inviteRes.json()).toMatchObject({ role: "editor", url: expect.stringContaining("/j/") });

    const addMember = await fetchWorker(
      `/api/board/member?board=${name}`,
      jsonRequest("POST", { email: "friend@example.com", role: "viewer" }, cookie),
    );
    expect(addMember.status).toBe(200);
    expect(await addMember.json()).toMatchObject({
      ok: true,
      members: expect.arrayContaining([{ email: "friend@example.com", role: "viewer" }]),
    });

    const deleteRes = await fetchWorker(`/api/board/delete?board=${name}`, jsonRequest("POST", { confirm: name }, cookie));
    expect(deleteRes.status).toBe(200);
    expect(await deleteRes.json()).toEqual({ ok: true });
  });

  it("editor can read and write, invite viewers, but not invite editors or manage", async () => {
    const owner = makeUser("owner");
    const editor = makeUser("editor");
    const { name } = await createBoard(owner);

    const { token } = await invite(owner, name, "editor");
    const editorCookie = await sessionCookie(editor);
    const joined = await joinViaInvite(editorCookie, token);
    expect(joined.status).toBe(302);

    const meta = await fetchWorker(`/api/board/meta?board=${name}`, { headers: { Cookie: editorCookie } });
    expect(meta.status).toBe(200);
    expect(await meta.json()).toMatchObject({
      board: name,
      owner: owner.email,
      role: "editor",
      level: "edit",
      canShare: true,
      canManage: false,
      signedIn: true,
    });

    const element = { id: "editor-el", version: 1, versionNonce: 1 };
    const save = await fetchWorker(
      `/api/save?board=${name}`,
      jsonRequest("POST", { elements: [element] }, editorCookie),
    );
    expect(save.status).toBe(200);

    const viewerInvite = await fetchWorker(
      `/api/board/invite?board=${name}`,
      jsonRequest("POST", { role: "viewer" }, editorCookie),
    );
    expect(viewerInvite.status).toBe(200);
    expect(await viewerInvite.json()).toMatchObject({ role: "viewer" });

    const editorInvite = await fetchWorker(
      `/api/board/invite?board=${name}`,
      jsonRequest("POST", { role: "editor" }, editorCookie),
    );
    expect(editorInvite.status).toBe(403);
    expect(await editorInvite.json()).toEqual({ error: "forbidden" });

    const memberChange = await fetchWorker(
      `/api/board/member?board=${name}`,
      jsonRequest("POST", { email: makeUser("other").email, role: "viewer" }, editorCookie),
    );
    expect(memberChange.status).toBe(403);
    expect(await memberChange.json()).toEqual({ error: "only the owner can change access" });

    const rename = await fetchWorker(`/api/board/rename?board=${name}`, jsonRequest("POST", { title: "nope" }, editorCookie));
    expect(rename.status).toBe(403);
    expect(await rename.json()).toEqual({ error: "only the owner can rename" });

    const deleteRes = await fetchWorker(
      `/api/board/delete?board=${name}`,
      jsonRequest("POST", { confirm: name }, editorCookie),
    );
    expect(deleteRes.status).toBe(403);
    expect(await deleteRes.json()).toEqual({ error: "only the owner can delete a board" });
  });

  it("viewer can read only and cannot write, invite or manage", async () => {
    const owner = makeUser("owner");
    const viewer = makeUser("viewer");
    const { name } = await createBoard(owner);
    const element = { id: "owner-el", version: 1, versionNonce: 1 };
    await fetchWorker(`/api/save?board=${name}&k=${TEST_EDIT_KEY}`, jsonRequest("POST", { elements: [element] }));

    const { token } = await invite(owner, name, "viewer");
    const viewerCookie = await sessionCookie(viewer);
    const joined = await joinViaInvite(viewerCookie, token);
    expect(joined.status).toBe(302);

    const meta = await fetchWorker(`/api/board/meta?board=${name}`, { headers: { Cookie: viewerCookie } });
    expect(meta.status).toBe(200);
    expect(await meta.json()).toMatchObject({
      board: name,
      role: "viewer",
      level: "view",
      canShare: false,
      canManage: false,
      signedIn: true,
    });

    const scene = await fetchWorker(`/api/scene?board=${name}`, { headers: { Cookie: viewerCookie } });
    expect(scene.status).toBe(200);
    expect(await scene.json()).toMatchObject({ elements: [element] });

    const save = await fetchWorker(
      `/api/save?board=${name}`,
      jsonRequest("POST", { elements: [{ id: "hack", version: 1, versionNonce: 1 }] }, viewerCookie),
    );
    expect(save.status).toBe(403);
    expect(await save.json()).toEqual({ error: "read-only" });

    const inviteRes = await fetchWorker(
      `/api/board/invite?board=${name}`,
      jsonRequest("POST", { role: "viewer" }, viewerCookie),
    );
    expect(inviteRes.status).toBe(403);
    expect(await inviteRes.json()).toEqual({ error: "no access" });

    const memberRes = await fetchWorker(
      `/api/board/member?board=${name}`,
      jsonRequest("POST", { email: makeUser("other").email, role: "viewer" }, viewerCookie),
    );
    expect(memberRes.status).toBe(403);
    expect(await memberRes.json()).toEqual({ error: "only the owner can change access" });

    const rename = await fetchWorker(`/api/board/rename?board=${name}`, jsonRequest("POST", { title: "nope" }, viewerCookie));
    expect(rename.status).toBe(403);
    expect(await rename.json()).toEqual({ error: "only the owner can rename" });

    const deleteRes = await fetchWorker(
      `/api/board/delete?board=${name}`,
      jsonRequest("POST", { confirm: name }, viewerCookie),
    );
    expect(deleteRes.status).toBe(403);
    expect(await deleteRes.json()).toEqual({ error: "only the owner can delete a board" });
  });

  it("signed-in non-members are denied without a key", async () => {
    const owner = makeUser("owner");
    const outsider = makeUser("outsider");
    const { name } = await createBoard(owner);
    const outsiderCookie = await sessionCookie(outsider);

    const scene = await fetchWorker(`/api/scene?board=${name}`, { headers: { Cookie: outsiderCookie } });
    expect(scene.status).toBe(401);
    expect(await scene.json()).toEqual({ error: "denied" });

    const save = await fetchWorker(`/api/save?board=${name}`, jsonRequest("POST", { elements: [] }, outsiderCookie));
    expect(save.status).toBe(401);
    expect(await save.json()).toEqual({ error: "denied" });

    const meta = await fetchWorker(`/api/board/meta?board=${name}`, { headers: { Cookie: outsiderCookie } });
    expect(meta.status).toBe(403);
    expect(await meta.json()).toEqual({ error: "no access" });

    const inviteRes = await fetchWorker(`/api/board/invite?board=${name}`, jsonRequest("POST", { role: "viewer" }, outsiderCookie));
    expect(inviteRes.status).toBe(403);
    expect(await inviteRes.json()).toEqual({ error: "no access" });

    const rename = await fetchWorker(`/api/board/rename?board=${name}`, jsonRequest("POST", { title: "nope" }, outsiderCookie));
    expect(rename.status).toBe(403);
    expect(await rename.json()).toEqual({ error: "only the owner can rename" });

    const root = await fetchWorker(`/?board=${name}`, { headers: { Cookie: outsiderCookie } });
    expect(root.status).toBe(403);
    expect(await root.text()).toContain("You don't have access");
  });

  it("combines key level and signed role without granting share/manage", async () => {
    const owner = makeUser("owner");
    const viewer = makeUser("viewer");
    const { name } = await createBoard(owner);
    const { token } = await invite(owner, name, "viewer");
    const viewerCookie = await sessionCookie(viewer);
    await joinViaInvite(viewerCookie, token);

    // Edit key upgrades the viewer's level to edit, but role remains viewer.
    const meta = await fetchWorker(`/api/board/meta?board=${name}&k=${TEST_EDIT_KEY}`, {
      headers: { Cookie: viewerCookie },
    });
    expect(meta.status).toBe(200);
    expect(await meta.json()).toMatchObject({
      role: "viewer",
      level: "edit",
      canShare: false,
      canManage: false,
      signedIn: true,
    });

    const save = await fetchWorker(
      `/api/save?board=${name}&k=${TEST_EDIT_KEY}`,
      jsonRequest("POST", { elements: [{ id: "via-key", version: 1, versionNonce: 1 }] }, viewerCookie),
    );
    expect(save.status).toBe(200);

    const rename = await fetchWorker(
      `/api/board/rename?board=${name}&k=${TEST_EDIT_KEY}`,
      jsonRequest("POST", { title: "still not owner" }, viewerCookie),
    );
    expect(rename.status).toBe(403);
    expect(await rename.json()).toEqual({ error: "only the owner can rename" });
  });

  it("accepts board_key cookies and lets a URL key take precedence", async () => {
    const name = makeBoardName();
    const scene = await fetchWorker(`/api/scene?board=${name}`, {
      headers: { Cookie: `foo=bar; board_key=${TEST_VIEW_KEY}; baz=1` },
    });
    expect(scene.status).toBe(200);
    expect(await scene.json()).toMatchObject({ rev: "0", elements: [] });

    const save = await fetchWorker(`/api/save?board=${name}`, {
      ...jsonRequest("POST", { elements: [] }),
      headers: { "content-type": "application/json", Cookie: `board_key=${TEST_VIEW_KEY}` },
    });
    expect(save.status).toBe(403);
    expect(await save.json()).toEqual({ error: "read-only" });

    const editScene = await fetchWorker(`/api/scene?board=${name}`, {
      headers: { Cookie: `board_key=${TEST_EDIT_KEY}` },
    });
    expect(editScene.status).toBe(200);

    // URL key wins over the cookie, including when it is wrong.
    const overridden = await fetchWorker(`/api/scene?board=${name}&k=wrong`, {
      headers: { Cookie: `board_key=${TEST_EDIT_KEY}` },
    });
    expect(overridden.status).toBe(401);
    expect(await overridden.json()).toEqual({ error: "denied" });
  });

  it("normalizes invalid board ids and uses the default board for keys", async () => {
    const bad = await fetchWorker("/api/scene?board=Bad%20Name");
    expect(bad.status).toBe(401);
    expect(await bad.json()).toEqual({ error: "denied" });

    const element = { id: "default-board-el", version: 1, versionNonce: 1 };
    const saved = await fetchWorker(
      `/api/save?board=Bad%20Name&k=${TEST_EDIT_KEY}`,
      jsonRequest("POST", { elements: [element] }),
    );
    expect(saved.status).toBe(200);

    const defaultScene = await fetchWorker(`/api/scene?board=board&k=${TEST_EDIT_KEY}`);
    expect(defaultScene.status).toBe(200);
    expect(await defaultScene.json()).toMatchObject({ elements: [element] });
  });

  it("rejects websocket upgrades only at the room when access is granted", async () => {
    const name = makeBoardName();
    const denied = await fetchWorker(`/api/ws?board=${name}`);
    expect(denied.status).toBe(401);
    expect(await denied.json()).toEqual({ error: "denied" });

    const upgrade = await fetchWorker(`/api/ws?board=${name}&k=${TEST_EDIT_KEY}`);
    expect(upgrade.status).toBe(400);
    expect(await upgrade.json()).toEqual({ error: "expected websocket" });
  });
});

