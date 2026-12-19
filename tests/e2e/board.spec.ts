import { createHmac } from "node:crypto";
import { expect, test, type BrowserContext, type Page } from "@playwright/test";

const EDIT_KEY = "test-edit-key";
const VIEW_KEY = "test-view-key";
const BASE_URL = "http://127.0.0.1:5199";

type SceneElement = { id: string; type: string; isDeleted?: boolean; text?: string };

declare global {
  interface Window {
    __api?: {
      getSceneElements(): SceneElement[];
      getAppState(): { viewModeEnabled?: boolean };
    };
  }
}

// Local dummy suite: runs by default (no BASE_URL) against vite dev with the
// test-only keys above. Preview specs (tests/e2e/preview-*.spec.ts) are only
// selected when BASE_URL points at the preview Worker.
test.skip(!!(process.env.BASE_URL || "").trim(), "local dummy board tests only run without BASE_URL");

function uniqueBoard(prefix: string): string {
  const rand = Math.random().toString(36).slice(2, 7);
  return `${prefix}-${Date.now().toString(36)}-${rand}`.toLowerCase();
}

function boardUrl(board: string, key: string): string {
  return `/?board=${encodeURIComponent(board)}&k=${encodeURIComponent(key)}`;
}

function trackRequests(context: BrowserContext): string[] {
  const urls: string[] = [];
  context.on("request", (request) => urls.push(request.url()));
  return urls;
}

function assertLocalOnly(urls: string[]): void {
  const external = urls.filter((url) => {
    if (!/^https?:\/\//i.test(url)) return false;
    return !url.startsWith(`${BASE_URL}/`);
  });
  expect(external, `unexpected external requests: ${external.join(", ")}`).toEqual([]);
  expect(urls.some((url) => /esm\.sh|unpkg\.com|jsdelivr\.net|fonts\.googleapis\.com|fonts\.gstatic\.com/i.test(url))).toBe(false);
}

async function waitLive(page: Page): Promise<void> {
  await page.waitForSelector('[data-testid="board-page"]');
  await page.waitForFunction(
    () => document.querySelector('[data-testid="conn-status"]')?.getAttribute("data-status") === "live",
    undefined,
    { timeout: 15_000 },
  );
}

async function waitSaved(page: Page): Promise<void> {
  await page.waitForFunction(
    () => document.querySelector('[data-testid="conn-status"]')?.getAttribute("data-status") === "saved",
    undefined,
    { timeout: 10_000 },
  );
}

async function sceneElements(page: Page): Promise<SceneElement[]> {
  return page.evaluate(() => window.__api?.getSceneElements() ?? []);
}

async function drawRectangle(page: Page): Promise<void> {
  // Focus the canvas, pick the rectangle tool, drag out a shape.
  await page.mouse.click(900, 650);
  await page.keyboard.press("r");
  await page.mouse.move(420, 280);
  await page.mouse.down();
  await page.mouse.move(600, 420, { steps: 8 });
  await page.mouse.up();
  await page.waitForFunction(
    () => (window.__api?.getSceneElements() ?? []).some((el) => el.type === "rectangle" && !el.isDeleted),
    undefined,
    { timeout: 10_000 },
  );
}

async function addText(page: Page, text: string): Promise<void> {
  await page.mouse.click(900, 650);
  await page.keyboard.press("t");
  await page.mouse.click(480, 520);
  await page.keyboard.type(text);
  await page.keyboard.press("Escape");
  await page.waitForFunction(
    (wanted) => (window.__api?.getSceneElements() ?? []).some((el) => el.type === "text" && el.text === wanted),
    text,
    { timeout: 10_000 },
  );
}

test.describe("board page v1 sync", () => {
  test("two tabs sync edits, reload persists, fonts come from the local bundle", async ({ browser }) => {
    test.setTimeout(90_000);
    const board = uniqueBoard("sync");
    const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    const requests = trackRequests(context);

    const tabA = await context.newPage();
    const tabB = await context.newPage();
    const errorsA: string[] = [];
    const errorsB: string[] = [];
    tabA.on("pageerror", (err) => errorsA.push(err.message));
    tabB.on("pageerror", (err) => errorsB.push(err.message));

    await Promise.all([tabA.goto(boardUrl(board, EDIT_KEY)), tabB.goto(boardUrl(board, EDIT_KEY))]);
    await Promise.all([waitLive(tabA), waitLive(tabB)]);
    await tabA.getByRole("button", { name: /Account menu/ }).click();
    await expect(tabA.getByRole("menu").getByText("editor", { exact: true })).toBeVisible();
    await tabA.keyboard.press("Escape");

    // Tab A draws; the debounced (600 ms) save reaches the room and is broadcast to tab B.
    await drawRectangle(tabA);
    await expect.poll(async () => (await sceneElements(tabB)).filter((el) => el.type === "rectangle" && !el.isDeleted).length, {
      timeout: 10_000,
    }).toBe(1);
    await waitSaved(tabA);

    // Reload tab B: the shape comes back from the v1 room init.
    await tabB.reload();
    await waitLive(tabB);
    await expect.poll(async () => (await sceneElements(tabB)).filter((el) => el.type === "rectangle" && !el.isDeleted).length, {
      timeout: 10_000,
    }).toBe(1);

    // A text element makes Excalidraw fetch its font. It must be served locally.
    const fontResponse = tabA.waitForResponse(
      (res) => res.url().includes("/excalidraw-assets/fonts/") && res.status() === 200,
      { timeout: 15_000 },
    );
    await addText(tabA, "hello local fonts");
    const response = await fontResponse;
    expect(response.headers()["content-type"]).toContain("woff2");

    // The text syncs to tab B as well, and survives a reload.
    await expect.poll(async () => (await sceneElements(tabB)).some((el) => el.type === "text" && el.text === "hello local fonts"), {
      timeout: 10_000,
    }).toBe(true);
    await waitSaved(tabA);

    assertLocalOnly(requests);
    expect(requests.some((url) => url.includes("/excalidraw-assets/fonts/"))).toBe(true);
    expect(errorsA).toEqual([]);
    expect(errorsB).toEqual([]);
    await context.close();
  });

  test("viewer link is read-only and cannot change the board", async ({ browser }) => {
    test.setTimeout(90_000);
    const board = uniqueBoard("view");

    // Seed a board with the edit key.
    const editorContext = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    const editor = await editorContext.newPage();
    await editor.goto(boardUrl(board, EDIT_KEY));
    await waitLive(editor);
    await drawRectangle(editor);
    await waitSaved(editor);
    await editorContext.close();

    // Open the same board with the view key in a fresh context.
    const viewerContext = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    const requests = trackRequests(viewerContext);
    const viewer = await viewerContext.newPage();
    const errors: string[] = [];
    viewer.on("pageerror", (err) => errors.push(err.message));

    await viewer.goto(boardUrl(board, VIEW_KEY));
    await viewer.waitForSelector('[data-testid="board-page"]');
    await expect(viewer.locator('[data-testid="board-page"]')).toHaveAttribute("data-level", "view");
    await expect(viewer.locator('[data-testid="conn-status"]')).toHaveAttribute("data-status", "readonly");
    await viewer.getByRole("button", { name: /Account menu/ }).click();
    await expect(viewer.getByRole("menu").getByText("viewer", { exact: true })).toBeVisible();
    await viewer.keyboard.press("Escape");
    expect(await viewer.evaluate(() => !!window.__api?.getAppState().viewModeEnabled)).toBe(true);

    // Viewers still see the scene.
    await expect.poll(async () => (await sceneElements(viewer)).filter((el) => el.type === "rectangle" && !el.isDeleted).length, {
      timeout: 10_000,
    }).toBe(1);

    // Try to draw: view mode ignores tools and nothing is added or saved.
    await viewer.mouse.click(900, 650);
    await viewer.keyboard.press("r");
    await viewer.mouse.move(300, 300);
    await viewer.mouse.down();
    await viewer.mouse.move(450, 420, { steps: 6 });
    await viewer.mouse.up();
    await viewer.waitForTimeout(1200);
    expect((await sceneElements(viewer)).filter((el) => !el.isDeleted)).toHaveLength(1);

    const sceneRes = await viewer.request.get(`/api/scene?board=${board}&k=${VIEW_KEY}`);
    expect(sceneRes.ok()).toBe(true);
    const scene = (await sceneRes.json()) as { elements: SceneElement[] };
    expect(scene.elements.filter((el) => !el.isDeleted)).toHaveLength(1);

    assertLocalOnly(requests);
    expect(errors).toEqual([]);
    await viewerContext.close();
  });
});

test("owner adds a viewer and sees the deletion notice on the open board", async ({ page }) => {
  const board = uniqueBoard("owner");
  const payload = Buffer.from(JSON.stringify({
    sub: board, email: board + "@example.test", name: "Test owner",
    exp: Math.floor(Date.now() / 1000) + 300,
  })).toString("base64url");
  const signature = createHmac("sha256", "test-session-secret-0123456789abcdef").update(payload).digest("base64url");
  await page.context().addCookies([{ name: "crab_session", value: payload + "." + signature, url: BASE_URL }]);
  await page.goto("/?board=" + board);
  await waitLive(page);
  await page.getByRole("button", { name: "Share board" }).click();
  const dialog = page.getByRole("dialog");
  const email = "reader@example.test";
  await dialog.getByPlaceholder("name@gmail.com").fill(email);
  const added = page.waitForResponse(r => r.url().includes("/api/board/member?") && r.request().method() === "POST");
  await dialog.getByRole("button", { name: "Add", exact: true }).click();
  expect((await added).ok()).toBe(true);
  await expect(dialog.getByLabel("Role for " + email)).toHaveValue("viewer");
  const meta = await page.request.get("/api/board/meta?board=" + board);
  expect((await meta.json()).members).toContainEqual(expect.objectContaining({ email, role: "viewer" }));
  await page.keyboard.press("Escape");
  const deleted = await page.request.post("/api/board/delete?board=" + board, { data: { confirm: board } });
  expect(deleted.ok()).toBe(true);
  await expect(page.getByRole("alertdialog")).toContainText("This board is gone");
});
