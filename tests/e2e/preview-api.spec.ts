/**
 * Preview E2E: real preview Worker API and board page using ephemeral `e2e-*`
 * boards created and deleted through the API. Runs only with BASE_URL set to
 * the preview host (the local dummy suite in board.spec.ts is the default).
 *
 * These tests never use the dev-only window.__api hook and never put keys or
 * cookies in URLs, logs or error messages.
 */
import type { Page } from "@playwright/test";
import {
  expect,
  newPreviewContext,
  redactSecrets,
  test,
  type PreviewFixture,
} from "./fixtures";

interface Scene {
  rev?: string;
  elements?: Array<Record<string, unknown>>;
  files?: Record<string, unknown>;
  appState?: Record<string, unknown>;
}

function rectangle(id: string, x: number): Record<string, unknown> {
  return {
    id,
    type: "rectangle",
    x,
    y: 40,
    width: 120,
    height: 80,
    angle: 0,
    strokeColor: "#1b1b1f",
    backgroundColor: "transparent",
    fillStyle: "solid",
    strokeWidth: 2,
    strokeStyle: "solid",
    roughness: 0,
    opacity: 100,
    groupIds: [],
    frameId: null,
    roundness: null,
    seed: 7,
    version: 1,
    versionNonce: 11,
    isDeleted: false,
    boundElements: null,
    updated: 1766000000000,
    link: null,
    locked: false,
    index: "a0",
  };
}

async function sceneOf(preview: PreviewFixture, board: string, cookie: string): Promise<Scene> {
  const res = await preview.get(`/api/scene?board=${encodeURIComponent(board)}`, cookie);
  expect(res.status).toBe(200);
  return (res.json || {}) as Scene;
}

function liveRectangles(scene: Scene): Array<Record<string, unknown>> {
  return (scene.elements || []).filter((el) => el.type === "rectangle" && !el.isDeleted);
}

async function waitLive(page: Page): Promise<void> {
  await page.waitForSelector('[data-testid="board-page"]');
  await page.waitForFunction(
    () => document.querySelector('[data-testid="conn-status"]')?.getAttribute("data-status") === "live",
    undefined,
    { timeout: 20_000 },
  );
}

async function waitSaved(page: Page): Promise<void> {
  await page.waitForFunction(
    () => document.querySelector('[data-testid="conn-status"]')?.getAttribute("data-status") === "saved",
    undefined,
    { timeout: 15_000 },
  );
}

test.describe("preview API with ephemeral boards", () => {
  test("persists scenes, enforces roles and deletes the ephemeral board", async ({ preview, boardFactory }) => {
    const board = await boardFactory({ title: "E2E API board" });
    const query = `?board=${encodeURIComponent(board.name)}`;

    // The owner session sees the freshly created board in /api/me.
    const me = await preview.get("/api/me", board.ownerCookie);
    expect(me.status).toBe(200);
    const meData = me.json as { user?: { email?: string }; boards?: Array<{ name?: string; role?: string }> };
    expect(meData.user?.email).toBe(preview.ownerEmail);
    expect(meData.boards).toContainEqual(expect.objectContaining({ name: board.name, role: "owner" }));

    // A request without a session is rejected and sees no user.
    const anonMe = await preview.get("/api/me");
    expect(anonMe.status).toBe(200);
    expect((anonMe.json as { user?: unknown }).user).toBeNull();
    expect((await preview.get(`/api/scene${query}`)).status).toBe(401);
    expect((await preview.post(`/api/save${query}`, "", { elements: [], files: {} })).status).toBe(401);

    // Owner reads an empty scene and saves one shape through the real API.
    const empty = await sceneOf(preview, board.name, board.ownerCookie);
    expect(empty.elements).toEqual([]);
    const saved = await preview.post(`/api/save${query}`, board.ownerCookie, {
      elements: [rectangle("preview-rect-1", 12)],
      files: {},
    });
    expect(saved.status).toBe(200);
    expect(saved.json).toMatchObject({ rev: expect.any(String) });
    const afterOwner = await sceneOf(preview, board.name, board.ownerCookie);
    expect(afterOwner.rev).toBe((saved.json as { rev: string }).rev);
    expect(liveRectangles(afterOwner)).toHaveLength(1);
    expect(liveRectangles(afterOwner)[0]).toMatchObject({ id: "preview-rect-1", x: 12 });

    // Editor can save, viewer can read but not write.
    const addEditor = await preview.post(`/api/board/member${query}`, board.ownerCookie, {
      email: preview.editorEmail,
      role: "editor",
    });
    expect(addEditor.status).toBe(200);
    const editorSave = await preview.post(`/api/save${query}`, preview.editorCookie, {
      elements: [rectangle("preview-rect-1", 12), rectangle("preview-rect-2", 200)],
      files: {},
    });
    expect(editorSave.status).toBe(200);

    const addViewer = await preview.post(`/api/board/member${query}`, board.ownerCookie, {
      email: preview.viewerEmail,
      role: "viewer",
    });
    expect(addViewer.status).toBe(200);
    const viewerScene = await sceneOf(preview, board.name, preview.viewerCookie);
    expect(liveRectangles(viewerScene)).toHaveLength(2);
    const viewerSave = await preview.post(`/api/save${query}`, preview.viewerCookie, {
      elements: [],
      files: {},
    });
    expect(viewerSave.status).toBe(403);
    expect(viewerSave.json).toEqual({ error: "read-only" });
    expect(liveRectangles(await sceneOf(preview, board.name, board.ownerCookie))).toHaveLength(2);

    // Owner deletes the ephemeral board; it is gone for reads and meta.
    const deleted = await preview.post(`/api/board/delete${query}`, board.ownerCookie, { confirm: board.name });
    expect(deleted.status).toBe(200);
    expect((await preview.get(`/api/board/meta${query}`, board.ownerCookie)).status).toBe(403);
    expect((await preview.get(`/api/scene${query}`, board.ownerCookie)).status).toBe(401);
  });
});

test.describe("preview board page without window.__api", () => {
  test("owner draws and saves through the page; viewer page stays read-only", async ({ browser, preview, boardFactory }) => {
    test.setTimeout(120_000);
    const board = await boardFactory({ title: "E2E UI board" });
    const query = `?board=${encodeURIComponent(board.name)}`;
    const addViewer = await preview.post(`/api/board/member${query}`, board.ownerCookie, {
      email: preview.viewerEmail,
      role: "viewer",
    });
    expect(addViewer.status).toBe(200);

    const ownerSession = await newPreviewContext(browser, preview, board.ownerCookie);
    const viewerSession = await newPreviewContext(browser, preview, preview.viewerCookie);
    const errors: string[] = [];
    let ownerBlocked: string[] = [];
    let viewerBlocked: string[] = [];
    try {
      const ownerPage = await ownerSession.context.newPage();
      ownerPage.on("pageerror", (err) => errors.push("owner: " + redactSecrets(err.message, preview.secrets)));
      await ownerPage.goto(`/${query}`);
      await waitLive(ownerPage);
      await expect(ownerPage.locator('[data-testid="board-page"]')).toHaveAttribute("data-level", "edit");
      // Production/preview builds must not expose the dev-only test hook.
      expect(await ownerPage.evaluate(() => "__api" in window)).toBe(false);

      // Draw a rectangle with the real canvas interaction, then confirm the
      // saved scene through the preview API (no window.__api).
      await ownerPage.mouse.click(900, 650);
      await ownerPage.keyboard.press("r");
      await ownerPage.mouse.move(420, 280);
      await ownerPage.mouse.down();
      await ownerPage.mouse.move(600, 420, { steps: 8 });
      await ownerPage.mouse.up();
      await expect
        .poll(async () => liveRectangles(await sceneOf(preview, board.name, board.ownerCookie)).length, {
          timeout: 20_000,
        })
        .toBe(1);
      await waitSaved(ownerPage);

      // Reload: still connected, still without window.__api, scene unchanged.
      await ownerPage.reload();
      await waitLive(ownerPage);
      expect(await ownerPage.evaluate(() => "__api" in window)).toBe(false);
      expect(liveRectangles(await sceneOf(preview, board.name, board.ownerCookie))).toHaveLength(1);

      // Viewer page: read-only state, still no window.__api, cannot draw.
      const viewerPage = await viewerSession.context.newPage();
      viewerPage.on("pageerror", (err) => errors.push("viewer: " + redactSecrets(err.message, preview.secrets)));
      await viewerPage.goto(`/${query}`);
      await viewerPage.waitForSelector('[data-testid="board-page"]');
      await expect(viewerPage.locator('[data-testid="board-page"]')).toHaveAttribute("data-level", "view");
      await expect(viewerPage.locator('[data-testid="conn-status"]')).toHaveAttribute("data-status", "readonly");
      expect(await viewerPage.evaluate(() => "__api" in window)).toBe(false);

      await viewerPage.mouse.click(900, 650);
      await viewerPage.keyboard.press("r");
      await viewerPage.mouse.move(300, 300);
      await viewerPage.mouse.down();
      await viewerPage.mouse.move(450, 420, { steps: 6 });
      await viewerPage.mouse.up();
      await viewerPage.waitForTimeout(1500);
      expect(liveRectangles(await sceneOf(preview, board.name, preview.viewerCookie))).toHaveLength(1);
      expect(liveRectangles(await sceneOf(preview, board.name, board.ownerCookie))).toHaveLength(1);

      const viewerSave = await preview.post(`/api/save${query}`, preview.viewerCookie, { elements: [], files: {} });
      expect(viewerSave.status).toBe(403);
      ownerBlocked = [...ownerSession.blocked];
      viewerBlocked = [...viewerSession.blocked];
    } finally {
      await ownerSession.context.close().catch(() => undefined);
      await viewerSession.context.close().catch(() => undefined);
    }

    expect(ownerBlocked, "owner page made requests outside the preview origin").toEqual([]);
    expect(viewerBlocked, "viewer page made requests outside the preview origin").toEqual([]);
    expect(errors).toEqual([]);
  });
});

test("preview peers exchange cursors and concurrent shapes over v2", async ({ browser, preview, boardFactory }) => {
  test.setTimeout(120_000);
  const board = await boardFactory({ title: "E2E simultaneous edits" });
  const query = "?board=" + encodeURIComponent(board.name);
  expect((await preview.post("/api/board/member" + query, board.ownerCookie, {
    email: preview.editorEmail, role: "editor",
  })).status).toBe(200);
  const owner = await newPreviewContext(browser, preview, board.ownerCookie);
  const editor = await newPreviewContext(browser, preview, preview.editorCookie);
  try {
    const [a, b] = await Promise.all([owner.context.newPage(), editor.context.newPage()]);
    const received = new Map<Page, Set<string>>();
    for (const page of [a, b]) {
      const shapes = new Set<string>();
      received.set(page, shapes);
      page.on("websocket", ws => ws.on("framereceived", ({ payload }) => {
        const msg = JSON.parse(payload.toString());
        if (msg.type === "patch") for (const element of msg.elements) shapes.add(element.type);
      }));
    }
    await Promise.all([a, b].map(async page => {
      await page.goto("/" + query);
      await waitLive(page);
      await expect(page.getByTestId("peer-avatar")).toHaveCount(1);
    }));
    await a.mouse.move(520, 350, { steps: 4 });
    await expect(b.getByTestId("cursor-label")).toBeVisible();
    async function draw(page: Page, key: string, x: number) {
      await page.mouse.click(950, 640);
      await page.keyboard.press(key);
      await page.mouse.move(x, 300);
      await page.mouse.down();
      await page.mouse.move(x + 130, 430, { steps: 5 });
      await page.mouse.up();
    }
    await Promise.all([draw(a, "r", 390), draw(b, "o", 740)]);
    await expect.poll(() => received.get(a)?.has("ellipse")).toBe(true);
    await expect.poll(() => received.get(b)?.has("rectangle")).toBe(true);
    const scene = await sceneOf(preview, board.name, board.ownerCookie);
    expect(scene.elements?.filter(el => !el.isDeleted).map(el => el.type).sort()).toEqual(["ellipse", "rectangle"]);
  } finally {
    await Promise.all([owner.context.close(), editor.context.close()]);
  }
});
