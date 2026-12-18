/**
 * Preview-only guard shared by the Playwright config, the preview fixtures and
 * their tests. Preview E2E creates test boards and mints sessions, so it must
 * never run against production or any host other than the preview Worker.
 */

export const PROD_HOST = "board.mairapvipproforsure.id.vn";

/** crab-board-preview.traipupgmobile.workers.dev */
export const PREVIEW_HOST_RE = /^crab-board-preview\.traipupgmobile\.workers\.dev$/i;

export function isPreviewHostname(hostname: string): boolean {
  const host = hostname.toLowerCase();
  return host !== PROD_HOST && PREVIEW_HOST_RE.test(host);
}

/** Validate BASE_URL and return its https origin (no path, query or userinfo). */
export function assertPreviewBase(raw: string | undefined): string {
  const value = (raw || "").trim().replace(/\/+$/, "");
  if (!value) {
    throw new Error("BASE_URL must be set to the preview Worker URL (https://crab-board-preview.traipupgmobile.workers.dev)");
  }
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new Error("BASE_URL is not a valid URL");
  }
  if (url.port || url.protocol !== "https:") {
    throw new Error("refusing preview E2E over a non-HTTPS BASE_URL");
  }
  if (url.hostname.toLowerCase() === PROD_HOST) {
    throw new Error("refusing to run preview E2E against production");
  }
  if (!isPreviewHostname(url.hostname)) {
    throw new Error(`refusing to run preview E2E against non-preview host ${url.hostname}`);
  }
  if (url.username || url.password || url.search || url.hash || (url.pathname && url.pathname !== "/")) {
    throw new Error("BASE_URL must be a bare preview origin (no path, query or credentials)");
  }
  return url.origin;
}
