import { expect, test, type Browser, type BrowserContext, type Page } from "@playwright/test";

/**
 * Local-only assertions inspect the development canvas API. Preview tests use real sessions.
 */
const BASE_URL = "http://127.0.0.1:5199";
const EDIT_KEY = "test-edit-key";

type SceneElement = {
  id: string;
  type: string;
  isDeleted?: boolean;
};

function uniqueBoard(prefix: string): string {
  const rand = Math.random().toString(36).slice(2, 7);
  return `${prefix}-${Date.now().toString(36)}-${rand}`.toLowerCase();
}

function boardUrl(board: string): string {
  return `${BASE_URL}/?board=${encodeURIComponent(board)}&k=${encodeURIComponent(EDIT_KEY)}`;
}

async function waitLive(page: Page): Promise<void> {
  await page.waitForSelector('[data-testid="board-page"]');
  // Excalidraw may repair conflicting fractional indices after concurrent inserts.
  await expect(page.getByTestId("conn-status")).toHaveAttribute("data-status", /^(live|saved)$/, { timeout: 15_000 });
}

/** Wait until this tab has no unsent local edits ("Saved" or idle "Live"). */
async function waitSynced(page: Page): Promise<void> {
  await page.waitForFunction(
    () => {
      const status = document.querySelector('[data-testid="conn-status"]')?.getAttribute("data-status");
      return status === "saved" || status === "live";
    },
    undefined,
    { timeout: 10_000 },
  );
}

async function sceneElements(page: Page): Promise<SceneElement[]> {
  return page.evaluate(() => {
    const api = (window as unknown as { __api?: { getSceneElements(): SceneElement[] } }).__api;
    return api?.getSceneElements() ?? [];
  });
}

async function waitForShapeCount(page: Page, type: string, count: number, timeout = 5_000): Promise<void> {
  await expect
    .poll(
      async () => (await sceneElements(page)).filter((el) => !el.isDeleted && el.type === type).length,
      { timeout },
    )
    .toBe(count);
}

/** Focus the canvas (and clear selection) and arm a tool. */
async function pickTool(page: Page, key: string): Promise<void> {
  await page.mouse.click(1000, 680);
  await page.keyboard.press(key);
}

/** Drag out the armed shape. Kept to only pointer events so two tabs can edit together. */
async function dragShape(
  page: Page,
  from: { x: number; y: number },
  to: { x: number; y: number },
): Promise<void> {
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.mouse.move(to.x, to.y, { steps: 2 });
  await page.mouse.up();
}

async function drawShape(
  page: Page,
  opts: { key: string; from: { x: number; y: number }; to: { x: number; y: number } },
): Promise<void> {
  await pickTool(page, opts.key);
  await dragShape(page, opts.from, opts.to);
}

async function openBoard(browser: Browser, board: string) {
  const context: BrowserContext = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  const page = await context.newPage();
  const errors: string[] = [];
  page.on("pageerror", (err) => errors.push(err.message));
  await page.goto(boardUrl(board));
  await waitLive(page);
  return { context, page, errors };
}

test("presence, fast sync and concurrent edits in two browser contexts", async ({ browser }) => {
  test.setTimeout(90_000);
  const board = uniqueBoard("presence");
  const a = await openBoard(browser, board);
  const b = await openBoard(browser, board);

  try {
    // A draws a rectangle; B must see it within 2 s.
    await drawShape(a.page, { key: "r", from: { x: 420, y: 280 }, to: { x: 600, y: 420 } });
    await waitForShapeCount(b.page, "rectangle", 1, 2_000);

    // B also has the live avatar stack and sees A's cursor label.
    await expect(b.page.getByTestId("live-avatars")).toBeVisible();
    await expect(b.page.getByTestId("peer-avatar")).toHaveCount(1);
    await a.page.mouse.move(700, 420);
    await a.page.mouse.move(740, 460, { steps: 4 });
    await expect
      .poll(
        async () =>
          b.page.locator('[data-testid="cursor-label"]').evaluateAll((labels) =>
            labels.some((label) => {
              const style = getComputedStyle(label);
              return style.display !== "none" && style.visibility !== "hidden" && Number.parseFloat(style.opacity) > 0.5;
            }),
          ),
        { timeout: 2_000 },
      )
      .toBe(true);
    await waitSynced(a.page);

    // Both edit different shapes in the same ~200 ms window: A a second
    // rectangle, B an ellipse. Arm both tools first, then race only the drags.
    const aBefore = new Set((await sceneElements(a.page)).filter((el) => !el.isDeleted).map((el) => el.id));
    const bBefore = new Set((await sceneElements(b.page)).filter((el) => !el.isDeleted).map((el) => el.id));
    expect([...aBefore]).toEqual([...bBefore]);

    await Promise.all([pickTool(a.page, "r"), pickTool(b.page, "o")]);
    await Promise.all([
      dragShape(a.page, { x: 285, y: 170 }, { x: 395, y: 275 }),
      dragShape(b.page, { x: 760, y: 180 }, { x: 900, y: 320 }),
    ]);

    // Both contexts converge on three shapes: two rectangles and one ellipse.
    for (const page of [a.page, b.page]) {
      await waitForShapeCount(page, "rectangle", 2, 5_000);
      await waitForShapeCount(page, "ellipse", 1, 5_000);
      await waitSynced(page);
    }

    const finalA = (await sceneElements(a.page)).filter((el) => !el.isDeleted);
    const finalB = (await sceneElements(b.page)).filter((el) => !el.isDeleted);
    expect(finalA).toHaveLength(3);
    expect(new Set(finalA.map((el) => el.id))).toEqual(new Set(finalB.map((el) => el.id)));

    // Persistence: a fresh reload still has all three merged shapes.
    const expectedIds = new Set(finalA.map((el) => el.id));
    await b.page.reload();
    await waitLive(b.page);
    await expect
      .poll(async () => {
        const current = (await sceneElements(b.page)).filter((el) => !el.isDeleted);
        return current.length === 3 && [...expectedIds].every((id) => current.some((el) => el.id === id));
      }, { timeout: 10_000 })
      .toBe(true);

    expect(a.errors).toEqual([]);
    expect(b.errors).toEqual([]);
  } finally {
    await a.context.close();
    await b.context.close();
  }
});

test("offline changes survive reconnect alongside a peer's edits", async ({ browser }) => {
  const board = uniqueBoard("offline");
  const a = await openBoard(browser, board);
  const b = await openBoard(browser, board);
  try {
    await a.context.setOffline(true);
    await expect(a.page.getByTestId("conn-status")).toHaveAttribute("data-status", "offline");
    await drawShape(a.page, { key: "r", from: { x: 420, y: 280 }, to: { x: 600, y: 420 } });
    await waitForShapeCount(a.page, "rectangle", 1);
    await drawShape(b.page, { key: "o", from: { x: 760, y: 180 }, to: { x: 900, y: 320 } });
    await expect(b.page.getByTestId("conn-status")).toHaveAttribute("data-status", "saved");
    await a.context.setOffline(false);
    await waitForShapeCount(b.page, "rectangle", 1);
    await waitForShapeCount(a.page, "ellipse", 1);
    await a.page.reload();
    await waitLive(a.page);
    await waitForShapeCount(a.page, "rectangle", 1);
    await waitForShapeCount(a.page, "ellipse", 1);
  } finally {
    await a.context.close();
    await b.context.close();
  }
});
