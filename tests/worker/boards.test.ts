import { reset } from "cloudflare:test";
import { beforeEach, describe, expect, it } from "vitest";
import {
  fetchWorker,
  invite,
  joinViaInvite,
  jsonRequest,
  makeBoardName,
  makeUser,
  sessionCookie,
  createBoard,
} from "./helpers";

beforeEach(async () => {
  await reset();
});

describe("boards API", () => {
  it("requires a session to create a board", async () => {
    const res = await fetchWorker("/api/boards", jsonRequest("POST", { name: makeBoardName() }));
    expect(res.status).toBe(401);
    expect(await res.json()).toEqual({ error: "sign in first" });
  });

  it("validates board ids and returns the created board shape", async () => {
    const owner = makeUser("creator");
    const cookie = await sessionCookie(owner);
    for (const bad of ["", "has space", "-leading", "_leading", "a".repeat(33), "bad/slash"]) {
      const res = await fetchWorker("/api/boards", jsonRequest("POST", { name: bad }, cookie));
      expect(res.status).toBe(400);
      expect(await res.json()).toEqual({ error: "board id must be a-z, 0-9, - or _ (max 32)" });
    }

    const name = "Mixed_Case-1";
    const created = await fetchWorker(
      "/api/boards",
      jsonRequest("POST", { name, title: "A title" }, cookie),
    );
    expect(created.status).toBe(200);
    expect(created.headers.get("content-type")).toBe("application/json; charset=utf-8");
    expect(created.headers.get("cache-control")).toBe("no-store");
    const body = (await created.json()) as { board: Record<string, unknown> };
    expect(body).toEqual({
      board: {
        name: "mixed_case-1",
        title: "A title",
        owner: owner.email,
        members: { [owner.email]: "owner" },
        createdAt: expect.any(Number),
        updatedAt: expect.any(Number),
      },
    });

    const defaultTitle = await fetchWorker(
      "/api/boards",
      jsonRequest("POST", { name: makeBoardName("notitle") }, cookie),
    );
    expect(defaultTitle.status).toBe(200);
    const defaultBody = (await defaultTitle.json()) as { board: { name: string; title: string } };
    expect(defaultBody.board.title).toBe(defaultBody.board.name);

    const longTitle = await fetchWorker(
      "/api/boards",
      jsonRequest("POST", { name: makeBoardName("long"), title: "x".repeat(100) }, cookie),
    );
    expect(longTitle.status).toBe(200);
    expect(((await longTitle.json()) as { board: { title: string } }).board.title).toHaveLength(80);
  });

  it("rejects duplicate board ids", async () => {
    const owner = makeUser("dup");
    const name = makeBoardName("dup");
    await createBoard(owner, { name });
    const { cookie } = await createBoard(makeUser("dup2"), { name: makeBoardName("dup2") });
    const res = await fetchWorker("/api/boards", jsonRequest("POST", { name }, cookie));
    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({ error: "that board id is taken" });
  });

  it("enforces the board cap per owner and frees slots on delete", async () => {
    const owner = makeUser("cap");
    const other = makeUser("othercap");
    const cookie = await sessionCookie(owner);
    const names: string[] = [];
    for (let i = 0; i < 5; i++) {
      const name = makeBoardName(`cap${i}`);
      names.push(name);
      const res = await fetchWorker("/api/boards", jsonRequest("POST", { name }, cookie));
      expect(res.status).toBe(200);
    }
    const sixth = await fetchWorker("/api/boards", jsonRequest("POST", { name: makeBoardName("cap6") }, cookie));
    expect(sixth.status).toBe(429);
    expect(await sixth.json()).toEqual({ error: "board limit reached", limit: 5 });

    const me = await fetchWorker("/api/me", { headers: { Cookie: cookie } });
    expect(await me.json()).toMatchObject({ owned: 5, cap: 5 });
    expect(((await (await fetchWorker("/api/me", { headers: { Cookie: cookie } })).json()) as { boards: unknown[] }).boards).toHaveLength(5);

    const otherBoard = await fetchWorker(
      "/api/boards",
      jsonRequest("POST", { name: makeBoardName("othercap") }, await sessionCookie(other)),
    );
    expect(otherBoard.status).toBe(200);

    const del = await fetchWorker(
      `/api/board/delete?board=${names[0]}`,
      jsonRequest("POST", { confirm: names[0] }, cookie),
    );
    expect(del.status).toBe(200);
    const replacement = await fetchWorker(
      "/api/boards",
      jsonRequest("POST", { name: makeBoardName("cap-replacement") }, cookie),
    );
    expect(replacement.status).toBe(200);
  });

  it("renames with owner-only permission and rejects empty titles", async () => {
    const owner = makeUser("renamer");
    const outsider = makeUser("outsider");
    const { name, cookie } = await createBoard(owner, { title: "Original" });
    const outsiderCookie = await sessionCookie(outsider);

    for (const title of ["", "   "]) {
      const res = await fetchWorker(`/api/board/rename?board=${name}`, jsonRequest("POST", { title }, cookie));
      expect(res.status).toBe(400);
      expect(await res.json()).toEqual({ error: "title cannot be empty" });
    }

    const missingBody = await fetchWorker(`/api/board/rename?board=${name}`, {
      method: "POST",
      headers: { Cookie: cookie },
    });
    expect(missingBody.status).toBe(400);
    expect(await missingBody.json()).toEqual({ error: "title cannot be empty" });

    const outsiderRename = await fetchWorker(
      `/api/board/rename?board=${name}`,
      jsonRequest("POST", { title: "No" }, outsiderCookie),
    );
    expect(outsiderRename.status).toBe(403);
    expect(await outsiderRename.json()).toEqual({ error: "only the owner can rename" });

    const renamed = await fetchWorker(
      `/api/board/rename?board=${name}`,
      jsonRequest("POST", { title: "  New Title  " }, cookie),
    );
    expect(renamed.status).toBe(200);
    expect(await renamed.json()).toEqual({ ok: true, title: "New Title" });

    const meta = await fetchWorker(`/api/board/meta?board=${name}`, { headers: { Cookie: cookie } });
    expect(await meta.json()).toMatchObject({ title: "New Title" });

    const long = await fetchWorker(
      `/api/board/rename?board=${name}`,
      jsonRequest("POST", { title: "y".repeat(120) }, cookie),
    );
    expect(long.status).toBe(200);
    expect(((await long.json()) as { title: string }).title).toHaveLength(80);
  });

  it("manages members with owner permissions, roles, limits and leave", async () => {
    const owner = makeUser("memberowner");
    const editor = makeUser("membereditor");
    const viewer = makeUser("memberviewer");
    const { name, cookie } = await createBoard(owner);
    const editorCookie = await sessionCookie(editor);

    const unsigned = await fetchWorker(
      `/api/board/member?board=${name}`,
      jsonRequest("POST", { email: editor.email, role: "editor" }),
    );
    expect(unsigned.status).toBe(401);
    expect(await unsigned.json()).toEqual({ error: "sign in first" });

    const badEmail = await fetchWorker(
      `/api/board/member?board=${name}`,
      jsonRequest("POST", { email: "not-an-email", role: "editor" }, cookie),
    );
    expect(badEmail.status).toBe(400);
    expect(await badEmail.json()).toEqual({ error: "that is not an email address" });

    const badRole = await fetchWorker(
      `/api/board/member?board=${name}`,
      jsonRequest("POST", { email: editor.email, role: "superadmin" }, cookie),
    );
    expect(badRole.status).toBe(400);
    expect(await badRole.json()).toEqual({ error: "bad role" });

    const ownerFixed = await fetchWorker(
      `/api/board/member?board=${name}`,
      jsonRequest("POST", { email: owner.email, role: "editor" }, cookie),
    );
    expect(ownerFixed.status).toBe(400);
    expect(await ownerFixed.json()).toEqual({ error: "owner role is fixed" });

    const added = await fetchWorker(
      `/api/board/member?board=${name}`,
      jsonRequest("POST", { email: `  ${editor.email.toUpperCase()}  `, role: "editor" }, cookie),
    );
    expect(added.status).toBe(200);
    expect(await added.json()).toEqual({
      ok: true,
      members: expect.arrayContaining([
        { email: owner.email, role: "owner" },
        { email: editor.email, role: "editor" },
      ]),
    });

    const notOwner = await fetchWorker(
      `/api/board/member?board=${name}`,
      jsonRequest("POST", { email: viewer.email, role: "viewer" }, editorCookie),
    );
    expect(notOwner.status).toBe(403);
    expect(await notOwner.json()).toEqual({ error: "only the owner can change access" });

    const changed = await fetchWorker(
      `/api/board/member?board=${name}`,
      jsonRequest("POST", { email: editor.email, role: "viewer" }, cookie),
    );
    expect(changed.status).toBe(200);
    expect(await changed.json()).toMatchObject({
      ok: true,
      members: expect.arrayContaining([{ email: editor.email, role: "viewer" }]),
    });

    const viewerMeta = await fetchWorker(`/api/board/meta?board=${name}`, { headers: { Cookie: editorCookie } });
    expect(await viewerMeta.json()).toMatchObject({ role: "viewer", level: "view" });

    const forbiddenDelete = await fetchWorker(
      `/api/board/member?board=${name}&email=${encodeURIComponent(viewer.email)}`,
      { method: "DELETE", headers: { Cookie: editorCookie } },
    );
    expect(forbiddenDelete.status).toBe(403);
    expect(await forbiddenDelete.json()).toEqual({ error: "forbidden" });

    const ownerRemovesSelf = await fetchWorker(
      `/api/board/member?board=${name}&email=${encodeURIComponent(owner.email)}`,
      { method: "DELETE", headers: { Cookie: cookie } },
    );
    expect(ownerRemovesSelf.status).toBe(403);
    expect(await ownerRemovesSelf.json()).toEqual({ error: "owner cannot be removed" });

    const leave = await fetchWorker(
      `/api/board/member?board=${name}&email=${encodeURIComponent(editor.email)}`,
      { method: "DELETE", headers: { Cookie: editorCookie } },
    );
    expect(leave.status).toBe(200);
    expect(await leave.json()).toEqual({
      ok: true,
      members: [{ email: owner.email, role: "owner" }],
    });

    const removedMeta = await fetchWorker(`/api/board/meta?board=${name}`, { headers: { Cookie: editorCookie } });
    expect(removedMeta.status).toBe(403);
    expect(await removedMeta.json()).toEqual({ error: "no access" });

    const unsignedDelete = await fetchWorker(`/api/board/member?board=${name}&email=${encodeURIComponent(editor.email)}`, {
      method: "DELETE",
    });
    expect(unsignedDelete.status).toBe(401);
    expect(await unsignedDelete.json()).toEqual({ error: "sign in first" });
  });

  it("enforces the 50-member limit", async () => {
    const owner = makeUser("limitowner");
    const { name, cookie } = await createBoard(owner);
    for (let i = 1; i < 50; i++) {
      const res = await fetchWorker(
        `/api/board/member?board=${name}`,
        jsonRequest("POST", { email: `member${i}@example.com`, role: "viewer" }, cookie),
      );
      expect(res.status).toBe(200);
    }
    const over = await fetchWorker(
      `/api/board/member?board=${name}`,
      jsonRequest("POST", { email: "member50@example.com", role: "viewer" }, cookie),
    );
    expect(over.status).toBe(429);
    expect(await over.json()).toEqual({ error: "member limit reached" });
  });

  it("returns member profiles once users have signed in", async () => {
    const owner = makeUser("profileowner");
    const editor = makeUser("profileeditor");
    await createBoard(owner);
    const board = await createBoard(owner);
    await fetchWorker("/", { headers: { Cookie: board.cookie } });
    const editorCookie = await sessionCookie(editor);
    await fetchWorker("/", { headers: { Cookie: editorCookie } });
    const { token } = await invite(owner, board.name, "editor");
    await joinViaInvite(editorCookie, token);

    const meta = await fetchWorker(`/api/board/meta?board=${board.name}`, { headers: { Cookie: board.cookie } });
    const body = (await meta.json()) as { members: Array<Record<string, string>> };
    expect(body.members).toEqual(
      expect.arrayContaining([
        { email: owner.email, role: "owner", name: owner.name, picture: owner.picture },
        { email: editor.email, role: "editor", name: editor.name, picture: editor.picture },
      ]),
    );
  });
});
