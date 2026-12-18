import { createHmac, randomUUID } from "node:crypto";
import { expect, test, type Page } from "@playwright/test";

async function signIn(page: Page, sub: string) {
  const payload = Buffer.from(JSON.stringify({
    sub, email: sub + "@example.test", name: sub, exp: Math.floor(Date.now() / 1000) + 300,
  })).toString("base64url");
  const sig = createHmac("sha256", "test-session-secret-0123456789abcdef").update(payload).digest("base64url");
  await page.context().addCookies([{ name: "crab_session", value: payload + "." + sig, url: "http://127.0.0.1:5199" }]);
}

test("create, filter, rename and confirm deletion from the dashboard", async ({ page }) => {
  const id = "plan-" + randomUUID().slice(0, 8);
  await signIn(page, id);
  await page.goto("/");
  const search = page.getByRole("searchbox");
  await expect(page.getByLabel("Search boards")).toBeVisible();
  await page.keyboard.press("n");
  const dialog = page.getByRole("dialog");
  await dialog.getByLabel("Title").fill(id.replace("-", " "));
  await expect(dialog.getByLabel("Board id")).toHaveValue(id);
  await dialog.getByRole("button", { name: "Create board" }).click();
  const card = page.getByRole("article");
  await expect(card).toBeVisible();
  await page.keyboard.press("/");
  await expect(search).toBeFocused();
  await search.fill("missing");
  await expect(card).toHaveCount(0);
  await search.press("Escape");
  await card.getByRole("button", { name: /Actions for/ }).click();
  await page.getByRole("menuitem", { name: "Rename" }).click();
  await dialog.getByLabel("Title").fill("Second draft");
  await dialog.getByRole("button", { name: "Save" }).click();
  await page.getByRole("button", { name: "Actions for Second draft" }).click();
  await page.getByRole("menuitem", { name: /Delete/ }).click();
  const confirm = page.getByRole("alertdialog");
  const del = confirm.getByRole("button", { name: "Delete board" });
  await expect(del).toBeDisabled();
  await confirm.getByRole("textbox").fill(id);
  const deleted = page.waitForResponse(r => r.url().includes("/api/board/delete?") && r.request().method() === "POST");
  await del.click();
  expect((await deleted).ok()).toBe(true);
  await expect(confirm).toBeHidden();
  await expect(card).toHaveCount(0);
  await page.reload();
  await expect(page.getByLabel("Search boards")).toBeVisible();
  await expect(card).toHaveCount(0);
});

test("a shared board can still be restored while Undo is hovered", async ({ page }) => {
  const name = "team-" + randomUUID().slice(0, 8);
  await signIn(page, name);
  expect((await page.request.post("/api/boards", { data: { name } })).ok()).toBe(true);
  const reader = "reader-" + name;
  expect((await page.request.post("/api/board/member?board=" + name, { data: { email: reader + "@example.test", role: "viewer" } })).ok()).toBe(true);
  await signIn(page, reader);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.emulateMedia({ reducedMotion: "reduce", colorScheme: "dark" });
  await page.goto("/");
  await page.getByRole("tab", { name: /Shared with me/ }).click();
  const actions = page.getByRole("button", { name: /Actions for/ });
  await actions.click();
  await page.getByRole("menuitem", { name: "Leave board" }).click();
  const undo = page.getByRole("button", { name: "Undo" });
  await undo.hover();
  await page.waitForTimeout(7300);
  await undo.click();
  await expect(actions).toBeVisible();
  await page.reload();
  await expect(actions).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
});

test("signed-out sketch loads locally and respects reduced motion", async ({ page }) => {
  await page.route("https://accounts.google.com/**", route => route.fulfill({ body: "", contentType: "text/javascript" }));
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.goto("/");
  const stroke = page.locator("[data-strokes] path").first();
  await expect(stroke).toBeAttached();
  await expect.poll(() => stroke.evaluate(el => parseFloat(getComputedStyle(el).strokeDashoffset))).toBe(0);
  await page.emulateMedia({ reducedMotion: "no-preference" });
  await expect.poll(() => stroke.evaluate(el => parseFloat(getComputedStyle(el).strokeDashoffset))).toBeGreaterThan(0);
});

test("dashboard shows a live editor, activity and the locally rendered drawing", async ({ page, context }) => {
  const name = "live-" + randomUUID().slice(0, 8);
  await signIn(page, name);
  const canvas = await context.newPage();
  await canvas.goto("/?board=" + name);
  await expect(canvas.getByTestId("conn-status")).toHaveAttribute("data-status", "live");
  const thumb = canvas.waitForResponse(r => r.request().method() === "PUT" && r.url().includes("/api/board/thumb?"), { timeout: 22000 });
  await canvas.mouse.click(900, 650);
  await canvas.keyboard.press("r");
  await canvas.mouse.move(420, 280);
  await canvas.mouse.down();
  await canvas.mouse.move(600, 420, { steps: 8 });
  await canvas.mouse.up();
  await expect(canvas.getByTestId("conn-status")).toHaveAttribute("data-status", "saved");
  const uploaded = await thumb;
  expect(uploaded.status()).toBe(200);
  expect(uploaded.request().postData()).toMatch(/<path\b/);
  await page.goto("/");
  const card = page.getByRole("article", { name });
  await expect(card.getByLabel("1 here now")).toBeVisible();
  await expect(card.getByText(/Edited .* by /)).toBeVisible();
  await expect.poll(() => card.locator("[data-thumb] img").evaluate(img => (img as HTMLImageElement).naturalWidth)).toBeGreaterThan(0);
  await canvas.close();
});

test("signed-in owner can copy a viewer link and open mobile sharing from commands", async ({ page, context }) => {
  const name = "commands-" + randomUUID().slice(0, 8);
  await signIn(page, name);
  await context.grantPermissions(["clipboard-read", "clipboard-write"], { origin: "http://127.0.0.1:5199" });
  await page.goto("/?board=" + name);
  await expect(page.getByTestId("conn-status")).toHaveAttribute("data-status", "live");
  await page.keyboard.press("Control+k");
  const invitation = page.waitForResponse(r => r.url().includes("/api/board/invite?") && r.request().method() === "POST");
  await page.getByRole("option", { name: /Copy viewer link/i }).click();
  const response = await invitation;
  expect(response.ok()).toBe(true);
  expect(response.request().postDataJSON().role).toBe("viewer");
  const { url } = await response.json();
  await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toBe(url);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.keyboard.press("Control+k");
  await page.getByRole("option", { name: /Invite people/i }).click();
  const sheet = page.getByRole("dialog", { name: /Share/ });
  await expect(sheet.getByPlaceholder("name@gmail.com")).toBeVisible();
  await expect.poll(() => sheet.evaluate(el => Math.abs(innerHeight - el.getBoundingClientRect().bottom))).toBeLessThan(2);
});
