import { env, reset, runInDurableObject } from "cloudflare:test";
import { beforeEach, describe, expect, it } from "vitest";
import {
  fetchWorker,
  invite,
  joinViaInvite,
  jsonRequest,
  makeBoardName,
  makeUser,
  rememberUser,
  sessionCookie,
  TEST_EDIT_KEY,
} from "./helpers";

beforeEach(async () => {
  await reset();
});

function registryStub() {
  return env.REGISTRY.get(env.REGISTRY.idFromName("global"));
}

describe("invitations", () => {
  it("requires an edit-level signed-in account to mint invites", async () => {
    const owner = makeUser("inviteowner");
    const viewer = makeUser("inviteviewer");
    const name = makeBoardName();
    const cookie = await rememberUser(owner);
    await fetchWorker("/api/boards", jsonRequest("POST", { name }, cookie));

    const unsigned = await fetchWorker(`/api/board/invite?board=${name}`, jsonRequest("POST", { role: "viewer" }));
    expect(unsigned.status).toBe(401);
    expect(await unsigned.json()).toEqual({ error: "sign in first" });

    const keyOnly = await fetchWorker(
      `/api/board/invite?board=${name}&k=${TEST_EDIT_KEY}`,
      jsonRequest("POST", { role: "viewer" }),
    );
    expect(keyOnly.status).toBe(401);
    expect(await keyOnly.json()).toEqual({ error: "sign in first" });

    const { token: viewerToken } = await invite(owner, name, "viewer");
    const viewerCookie = await sessionCookie(viewer);
    await joinViaInvite(viewerCookie, viewerToken);
    const viewerInvite = await fetchWorker(
      `/api/board/invite?board=${name}`,
      jsonRequest("POST", { role: "viewer" }, viewerCookie),
    );
    expect(viewerInvite.status).toBe(403);
    expect(await viewerInvite.json()).toEqual({ error: "no access" });

    const badRole = await fetchWorker(
      `/api/board/invite?board=${name}`,
      jsonRequest("POST", { role: "owner" }, cookie),
    );
    expect(badRole.status).toBe(403);
    expect(await badRole.json()).toEqual({ error: "bad role" });

    const missingBody = await fetchWorker(`/api/board/invite?board=${name}`, {
      method: "POST",
      headers: { Cookie: cookie },
    });
    expect(missingBody.status).toBe(200);
    expect(await missingBody.json()).toMatchObject({ role: "viewer", url: expect.stringContaining(`/j/`) });
  });

  it("creates 14-day URLs and joins a signed-in user at edit or view role", async () => {
    const owner = makeUser("lifeowner");
    const editor = makeUser("lifeeditor");
    const viewer = makeUser("lifeviewer");
    const cookie = await rememberUser(owner);
    const name = makeBoardName();
    await fetchWorker("/api/boards", jsonRequest("POST", { name }, cookie));

    const before = Date.now();
    const editorInvite = await invite(owner, name, "editor");
    const after = Date.now();
    expect(editorInvite.url).toBe(`https://board.test/j/${editorInvite.token}`);
    expect(editorInvite.role).toBe("editor");
    expect(editorInvite.token).toMatch(/^[a-f0-9]{32}$/);
    expect(editorInvite.expiresAt).toBeGreaterThanOrEqual(before + 14 * 24 * 3600 * 1000);
    expect(editorInvite.expiresAt).toBeLessThanOrEqual(after + 14 * 24 * 3600 * 1000);

    const unsignedLanding = await fetchWorker(`/j/${editorInvite.token}`);
    expect(unsignedLanding.status).toBe(200);
    expect(unsignedLanding.headers.get("content-type")).toBe("text/html; charset=utf-8");
    const landingHtml = await unsignedLanding.text();
    expect(landingHtml).toContain("Sign in to open a board");
    expect(landingHtml).toContain(`/j/${editorInvite.token}`);

    const editorCookie = await sessionCookie(editor);
    const joinedEditor = await joinViaInvite(editorCookie, editorInvite.token);
    expect(joinedEditor.status).toBe(302);
    expect(joinedEditor.headers.get("location")).toBe(`/?board=${encodeURIComponent(name)}`);

    const editorMeta = await fetchWorker(`/api/board/meta?board=${name}`, { headers: { Cookie: editorCookie } });
    expect(await editorMeta.json()).toMatchObject({ role: "editor", level: "edit", canShare: true, canManage: false });

    const saved = await fetchWorker(`/api/save?board=${name}`, jsonRequest("POST", { elements: [] }, editorCookie));
    expect(saved.status).toBe(200);

    const { token: viewerToken } = await invite(owner, name, "viewer");
    const viewerCookie = await sessionCookie(viewer);
    const joinedViewer = await joinViaInvite(viewerCookie, viewerToken);
    expect(joinedViewer.status).toBe(302);
    const viewerMeta = await fetchWorker(`/api/board/meta?board=${name}`, { headers: { Cookie: viewerCookie } });
    expect(await viewerMeta.json()).toMatchObject({ role: "viewer", level: "view", canShare: false, canManage: false });

    const meta = await fetchWorker(`/api/board/meta?board=${name}`, { headers: { Cookie: cookie } });
    const members = ((await meta.json()) as { members: Array<{ email: string; role: string }> }).members;
    expect(members).toEqual(
      expect.arrayContaining([
        { email: owner.email, role: "owner", name: owner.name, picture: owner.picture },
        { email: editor.email, role: "editor", name: editor.email, picture: "" },
        { email: viewer.email, role: "viewer", name: viewer.email, picture: "" },
      ]),
    );
  });

  it("keeps an existing member's role when they open another invite", async () => {
    const owner = makeUser("existingowner");
    const user = makeUser("existinguser");
    const { name } = await createOwnerBoard(owner);
    const { token: viewerToken } = await invite(owner, name, "viewer");
    const userCookie = await sessionCookie(user);
    await joinViaInvite(userCookie, viewerToken);

    const { token: editorToken } = await invite(owner, name, "editor");
    const secondJoin = await joinViaInvite(userCookie, editorToken);
    expect(secondJoin.status).toBe(302);
    const meta = await fetchWorker(`/api/board/meta?board=${name}`, { headers: { Cookie: userCookie } });
    expect(await meta.json()).toMatchObject({ role: "viewer", level: "view" });
  });

  it("sanitizes token characters and rejects unknown invite tokens", async () => {
    const owner = makeUser("sanitizeowner");
    const invitee = makeUser("sanitizeinvitee");
    const { name } = await createOwnerBoard(owner);
    const { token } = await invite(owner, name, "editor");
    const sanitized = `${token.slice(0, 4)}-${token.slice(4, 8)}/${token.slice(8)}`;
    const cookie = await sessionCookie(invitee);
    const joined = await joinViaInvite(cookie, sanitized);
    expect(joined.status).toBe(302);

    const unknown = await fetchWorker("/j/deadbeef", { headers: { Cookie: cookie } });
    expect(unknown.status).toBe(404);
    const html = await unknown.text();
    expect(html).toContain("You don't have access");
    expect(html).toContain("that invite");

    const unknownUnsigned = await fetchWorker("/j/deadbeef");
    expect(unknownUnsigned.status).toBe(200);
    expect(await unknownUnsigned.text()).toContain("Sign in to open a board");
  });

  it("expired invites are rejected by the Registry with 410 and shown as no-access by /j", async () => {
    const owner = makeUser("expiredowner");
    const user = makeUser("expireduser");
    const { name } = await createOwnerBoard(owner);
    const { token } = await invite(owner, name, "editor");

    const stub = registryStub();
    await runInDurableObject(stub, async (_instance, state) => {
      const key = `invite:${token}`;
      const existing = await state.storage.get<Record<string, unknown>>(key);
      expect(existing).toBeTruthy();
      await state.storage.put(key, { ...existing, expiresAt: Date.now() - 1000 });
    });

    // Actual legacy behaviour: the Registry returns HTTP 410 {error:"expired"}.
    const directJoin = await stub.fetch(
      new Request("https://registry/join", {
        method: "POST",
        body: JSON.stringify({ token, email: user.email }),
      }),
    );
    expect(directJoin.status).toBe(410);
    expect(await directJoin.json()).toEqual({ error: "expired" });

    const directInvite = await stub.fetch(new Request(`https://registry/invite?token=${token}`));
    expect(directInvite.status).toBe(410);
    expect(await directInvite.json()).toEqual({ error: "expired" });

    // Actual legacy Worker /j/:token maps every failed join to its 404 no-access page.
    const workerJoin = await fetchWorker(`/j/${token}`, { headers: { Cookie: await sessionCookie(user) } });
    expect(workerJoin.status).toBe(404);
    expect(await workerJoin.text()).toContain("You don't have access");

    const ownerCookie = await sessionCookie(owner);
    const meta = await fetchWorker(`/api/board/meta?board=${name}`, { headers: { Cookie: ownerCookie } });
    const body = (await meta.json()) as { members: Array<{ email: string }> };
    expect(body.members.map((m) => m.email)).toEqual([owner.email]);
  });
});

async function createOwnerBoard(owner: ReturnType<typeof makeUser>) {
  const cookie = await rememberUser(owner);
  const name = makeBoardName();
  const res = await fetchWorker("/api/boards", jsonRequest("POST", { name }, cookie));
  expect(res.status).toBe(200);
  return { name, cookie };
}
