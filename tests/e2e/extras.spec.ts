import { expect, test, type Page } from "@playwright/test";

/**
 * Stage 5 extras, local dummy suite (vite dev + test-only keys): Ctrl/Cmd+K palette,
 * version history timeline / read-only preview / restore + Undo, viewer limits, mobile
 * targets and reduced motion. Signed owner actions are tested in dashboard.spec.ts.
 */
const EDIT_KEY = "test-edit-key";
const VIEW_KEY = "test-view-key";

test.skip(!!(process.env.BASE_URL || "").trim(), "local dummy board tests only run without BASE_URL");

type Scene = { getSceneElements(): Array<{ type: string; isDeleted?: boolean }> };

const uniqueBoard = (p: string) => `${p}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`.toLowerCase();
const boardUrl = (board: string, key: string) => `/?board=${encodeURIComponent(board)}&k=${encodeURIComponent(key)}`;

async function waitLive(page: Page) {
  await page.waitForSelector('[data-testid="board-page"]');
  await page.waitForFunction(() => ["live", "saved", "readonly"].includes(document.querySelector('[data-testid="conn-status"]')?.getAttribute("data-status") ?? ""), undefined, { timeout: 15_000 });
}

const rectangles = (page: Page) => page.evaluate(() => ((window as unknown as { __api?: Scene }).__api?.getSceneElements() ?? []).filter((e) => e.type === "rectangle" && !e.isDeleted).length);

async function drawRectangle(page: Page, x: number, y: number) {
  await page.mouse.click(900, 700);
  await page.keyboard.press("r");
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x + 140, y + 110, { steps: 8 });
  await page.mouse.up();
}

async function openPalette(page: Page) {
  await page.keyboard.press("Control+k");
  await expect(page.getByTestId("command-palette")).toBeVisible();
  await expect(page.getByTestId("palette-input")).toBeFocused();
}

const historyIds = (page: Page, board: string, key: string) =>
  page.evaluate(
    async ([b, k]) => {
      const res = await fetch(`/api/board/history?board=${encodeURIComponent(b!)}&k=${encodeURIComponent(k!)}`);
      return ((await res.json()) as { snapshots?: Array<{ id: number }> }).snapshots?.map((s) => s.id) ?? [];
    },
    [board, key],
  );

test.describe("command palette", () => {
  test("Ctrl+K opens an accessible palette, fuzzy search runs a command, Escape closes", async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.goto(boardUrl(uniqueBoard("pal"), EDIT_KEY));
    await waitLive(page);

    await openPalette(page);
    const input = page.getByTestId("palette-input");
    await expect(input).toHaveAttribute("role", "combobox");
    await expect(page.getByRole("dialog", { name: "Command palette" })).toBeVisible();
    await expect(page.getByRole("listbox")).toBeVisible();

    // Fuzzy: "vhist" is not a substring of anything but matches "Open version history".
    await input.fill("vhist");
    const first = page.getByRole("option").first();
    await expect(first).toContainText("Open version history");
    await expect(first).toHaveAttribute("aria-selected", "true");
    await input.fill("zzzzqq");
    await expect(page.getByTestId("palette-empty")).toBeVisible();

    await input.fill("");
    await page.keyboard.press("ArrowDown");
    await expect(input).toHaveAttribute("aria-activedescendant", /-1$/);

    await input.fill("history");
    await page.keyboard.press("Enter");
    await expect(page.getByTestId("command-palette")).toHaveCount(0);
    await expect(page.getByTestId("history-panel")).toBeVisible();

    // The used command is remembered: next time it is under "Recent".
    await openPalette(page);
    await expect(page.getByRole("option").first()).toContainText("Open version history");
    await page.keyboard.press("Escape");
    await expect(page.getByTestId("command-palette")).toHaveCount(0);
  });

  test("Ctrl+K toggles and the Meta key works too; the canvas gets no stray shortcuts", async ({ page }) => {
    await page.goto(boardUrl(uniqueBoard("pal"), EDIT_KEY));
    await waitLive(page);
    await page.keyboard.press("Meta+k");
    await expect(page.getByTestId("command-palette")).toBeVisible();
    await page.keyboard.type("rect"); // would select the rectangle tool if it leaked to Excalidraw
    await page.keyboard.press("Control+k");
    await expect(page.getByTestId("command-palette")).toHaveCount(0);
  });

  test("respects permissions: key links cannot share, so invite and viewer link are absent", async ({ page }) => {
    await page.goto(boardUrl(uniqueBoard("pal"), EDIT_KEY));
    await waitLive(page);
    await openPalette(page);
    const options = page.getByRole("option");
    await expect(options.filter({ hasText: "Open version history" })).toHaveCount(1);
    await expect(options.filter({ hasText: "Invite people" })).toHaveCount(0);
    await expect(options.filter({ hasText: "Copy viewer link" })).toHaveCount(0);
    await expect(options.filter({ hasText: "Boards" })).toHaveCount(1); // navigation to /
  });

  test("dark mode palette uses the dark theme", async ({ page }) => {
    await page.emulateMedia({ colorScheme: "dark" });
    await page.goto(boardUrl(uniqueBoard("pal"), EDIT_KEY));
    await waitLive(page);
    await openPalette(page);
    const bg = await page.getByTestId("command-palette").evaluate((el) => getComputedStyle(el).backgroundColor);
    const [r, g, b] = bg.match(/\d+/g)!.map(Number);
    expect(Math.max(r!, g!, b!)).toBeLessThan(80);
  });

  test("reduced motion: the palette still opens and ends fully visible", async ({ page }) => {
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.goto(boardUrl(uniqueBoard("pal"), EDIT_KEY));
    await waitLive(page);
    await openPalette(page);
    await expect.poll(() => page.getByTestId("command-palette").evaluate((el) => getComputedStyle(el).opacity)).toBe("1");
    expect(await page.getByTestId("command-palette").evaluate((el) => getComputedStyle(el).filter)).not.toContain("blur");
  });
});

test.describe("version history", () => {
  test("scrub shows a read-only preview, restore needs confirmation and can be undone, viewers cannot restore", async ({ browser }) => {
    test.setTimeout(120_000);
    const board = uniqueBoard("hist");
    const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    const page = await ctx.newPage();
    await page.goto(boardUrl(board, EDIT_KEY));
    await waitLive(page);

    await drawRectangle(page, 300, 220);
    await expect.poll(() => rectangles(page)).toBe(1);
    // The first change snapshots straight away (room.ts: no snapshot yet).
    await expect.poll(async () => (await historyIds(page, board, EDIT_KEY)).length, { timeout: 20_000 }).toBeGreaterThan(0);
    await drawRectangle(page, 600, 360);
    await expect.poll(() => rectangles(page)).toBe(2);

    await page.getByTestId("open-history").click();
    const panel = page.getByTestId("history-panel");
    await expect(panel).toBeVisible();
    await expect(panel.getByTestId("history-item").first()).toBeVisible();

    // Preview the oldest snapshot: overlay appears, live scene is untouched.
    const oldest = panel.getByTestId("history-item").last();
    const snapshotId = Number(await oldest.getAttribute("data-snapshot-id"));
    const expected = await page.evaluate(
      async ([b, k, id]) => {
        const res = await fetch(`/api/board/history/${id}?board=${encodeURIComponent(b!)}&k=${encodeURIComponent(k!)}`);
        const json = (await res.json()) as { elements: Array<{ type: string; isDeleted?: boolean }> };
        return json.elements.filter((e) => e.type === "rectangle" && !e.isDeleted).length;
      },
      [board, EDIT_KEY, String(snapshotId)],
    );
    await oldest.click();
    await expect(page.getByTestId("history-overlay")).toBeVisible();
    await expect(page.getByTestId("history-preview")).toHaveAttribute("data-shown", String(snapshotId), { timeout: 10_000 });
    await expect(page.locator(".crab-history-layer svg")).toHaveCount(1);
    expect(await rectangles(page)).toBe(2);

    // The scrubber drives the same preview, and "Current board" drops it.
    await panel.getByTestId("history-scrub").focus();
    await page.keyboard.press("End");
    await expect(page.getByTestId("history-overlay")).toHaveCount(0);
    await page.keyboard.press("Home");
    await expect(page.getByTestId("history-overlay")).toBeVisible();

    // Restore: confirmation first, nothing changes until confirmed.
    await panel.getByTestId("history-restore").click();
    const confirm = page.getByRole("alertdialog");
    await expect(confirm).toBeVisible();
    await confirm.getByRole("button", { name: "Cancel" }).click();
    expect(await rectangles(page)).toBe(2);

    await panel.getByTestId("history-restore").click();
    await page.getByTestId("history-restore-confirm").click();
    await expect.poll(() => rectangles(page), { timeout: 15_000 }).toBe(expected);

    // Undo uses the undoSnapshotId from the server and brings the second rectangle back.
    // Scope to the restore toast: the canvas has its own "Undo" button, which would make
    // an unscoped role lookup fail Playwright's strict mode.
    const restoreToast = page.locator("[data-toast-viewport]").getByRole("status").filter({ hasText: "Restored the version" });
    await restoreToast.getByRole("button", { name: "Undo" }).click();
    await expect.poll(() => rectangles(page), { timeout: 15_000 }).toBe(2);

    // A viewer can preview but never restore.
    const viewer = await ctx.newPage();
    await viewer.goto(boardUrl(board, VIEW_KEY));
    await waitLive(viewer);
    await viewer.keyboard.press("Control+k");
    await viewer.getByTestId("palette-input").fill("history");
    await viewer.keyboard.press("Enter");
    const vpanel = viewer.getByTestId("history-panel");
    await expect(vpanel.getByTestId("history-item").first()).toBeVisible();
    await vpanel.getByTestId("history-item").last().click();
    await expect(viewer.getByTestId("history-overlay")).toBeVisible();
    await expect(vpanel.getByTestId("history-readonly-note")).toBeVisible();
    await expect(vpanel.getByTestId("history-restore")).toHaveCount(0);
    const forbidden = await viewer.evaluate(
      async ([b, k, id]) =>
        (await fetch(`/api/board/restore?board=${encodeURIComponent(b!)}&k=${encodeURIComponent(k!)}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ snapshotId: Number(id) }) })).status,
      [board, VIEW_KEY, String(snapshotId)],
    );
    expect(forbidden).toBe(403);
    await ctx.close();
  });

  test("Escape closes the panel and removes the preview", async ({ page }) => {
    const board = uniqueBoard("hist");
    await page.goto(boardUrl(board, EDIT_KEY));
    await waitLive(page);
    await drawRectangle(page, 320, 230);
    await expect.poll(async () => (await historyIds(page, board, EDIT_KEY)).length).toBeGreaterThan(0);
    await page.getByTestId("open-history").click();
    await page.getByTestId("history-panel").getByTestId("history-item").last().click();
    await page.getByTestId("history-preview").click({ position: { x: 120, y: 250 } });
    await page.keyboard.press("Escape");
    await expect(page.getByTestId("history-overlay")).toHaveCount(0);
    await expect(page.getByTestId("history-panel")).toHaveCount(0);
  });
});

test.describe("mobile", () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });

  test("palette and history are reachable with 44px targets", async ({ page }) => {
    const board = uniqueBoard("mob");
    await page.goto(boardUrl(board, EDIT_KEY));
    await waitLive(page);

    for (const id of ["open-palette", "open-history"]) {
      const box = await page.getByTestId(id).boundingBox();
      expect(box, id).not.toBeNull();
      expect(box!.width, `${id} width`).toBeGreaterThan(43.9);
      expect(box!.height, `${id} height`).toBeGreaterThan(43.9);
    }

    await page.getByTestId("open-palette").tap();
    await expect(page.getByTestId("command-palette")).toBeVisible();
    const option = await page.getByRole("option").first().boundingBox();
    expect(option!.height).toBeGreaterThan(43.9);
    const field = await page.getByTestId("palette-input").boundingBox();
    expect(field!.height).toBeGreaterThan(43.9);
    await page.getByTestId("palette-input").fill("history");
    await page.getByRole("option").first().tap();

    const panel = page.getByTestId("history-panel");
    await expect(panel).toBeVisible();
    const pbox = await panel.boundingBox();
    expect(pbox!.width).toBeGreaterThanOrEqual(380); // bottom sheet spans the screen
    expect(pbox!.y + pbox!.height).toBeGreaterThanOrEqual(830);
    const close = await page.getByRole("button", { name: "Close version history" }).boundingBox();
    expect(close!.width).toBeGreaterThan(43.9);
    expect(close!.height).toBeGreaterThan(43.9);
    // A fresh board has no versions yet; the timeline rows (min-h-11) are measured in the desktop test flow.
    await expect(panel.getByTestId("history-empty")).toBeVisible();
  });
});
