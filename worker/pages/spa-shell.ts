/**
 * SPA shell: the built index.html with the board boot config injected.
 *
 * `window.__CFG` has the same shape as the legacy pages.js shell injected, so
 * the client access logic does not change. The JSON is escaped so a board id,
 * title, user name or key containing `</script>` or `<!--` can never break
 * out of the inline script.
 */
import { esc } from "./shared";
import type { BootConfig, HomeConfig } from "../../shared/api";

export const BOOT_CONFIG_MARKER = "<!--crab:cfg-->";

const SCRIPT_ESCAPES: Record<string, string> = {
  "<": "\\u003c",
  ">": "\\u003e",
  "&": "\\u0026",
  "\u2028": "\\u2028",
  "\u2029": "\\u2029",
};

/** JSON that is safe inside an inline <script> element. */
export function serializeBootConfig(cfg: unknown): string {
  return JSON.stringify(cfg ?? null).replace(/[<>&\u2028\u2029]/g, (ch) => SCRIPT_ESCAPES[ch] ?? ch);
}

/** Inline script tag assigning window.__CFG. */
export function bootConfigScript(cfg: BootConfig): string {
  return `<script>window.__CFG = ${serializeBootConfig(cfg)};</script>`;
}

/**
 * Insert the boot config into index.html. Prefers the crab:cfg marker left in
 * index.html; falls back to before </head>, then to the front of the document.
 */
export function injectBootConfig(html: string, cfg: BootConfig): string {
  return injectScriptTag(html, bootConfigScript(cfg));
}

/** Inline script tag assigning window.__HOME (the signed-in boards page). */
export function homeConfigScript(home: HomeConfig): string {
  return `<script>window.__HOME = ${serializeBootConfig(home)};</script>`;
}

function injectScriptTag(html: string, tag: string): string {
  if (html.includes(BOOT_CONFIG_MARKER)) {
    return html.replace(BOOT_CONFIG_MARKER, () => tag);
  }
  const headClose = /<\/head\s*>/i.exec(html);
  if (headClose && headClose.index >= 0) {
    return html.slice(0, headClose.index) + tag + html.slice(headClose.index);
  }
  return tag + html;
}

export interface AssetFetcher {
  fetch(input: Request): Promise<Response>;
}

/**
 * Fetch /index.html from the assets binding and return the board shell with
 * __CFG injected. Throws if the built shell is missing so the caller can fall
 * back or surface an error.
 */
export async function spaShell(assets: AssetFetcher, cfg: BootConfig, requestUrl?: URL | string): Promise<Response> {
  const base = typeof requestUrl === "string" ? new URL(requestUrl) : requestUrl || new URL("https://board.local/");
  const assetUrl = new URL("/index.html", base);
  const asset = await assets.fetch(new Request(assetUrl, { method: "GET" }));
  if (!asset.ok) {
    throw new Error(`spa shell missing: /index.html (${asset.status})`);
  }
  const html = (await asset.text()).replace("<title>Crab Board</title>", () => `<title>Board - ${esc(cfg.board)}</title>`);
  return new Response(injectBootConfig(html, cfg), {
    status: 200,
    headers: {
      "content-type": "text/html; charset=utf-8",
      "cache-control": "no-store",
    },
  });
}

/**
 * The same built shell for the signed-in boards page: `window.__HOME` carries the
 * first page of data so the grid renders without a loading flash. The SPA then
 * refreshes it from /api/me.
 */
export async function homeShell(assets: AssetFetcher, home: HomeConfig, requestUrl?: URL | string, status = 200): Promise<Response> {
  const base = typeof requestUrl === "string" ? new URL(requestUrl) : requestUrl || new URL("https://board.local/");
  const asset = await assets.fetch(new Request(new URL("/index.html", base), { method: "GET" }));
  if (!asset.ok) {
    throw new Error(`spa shell missing: /index.html (${asset.status})`);
  }
  const html = (await asset.text()).replace("<title>Crab Board</title>", "<title>Your boards · Crab Board</title>");
  return new Response(injectScriptTag(html, homeConfigScript(home)), {
    status,
    headers: {
      "content-type": "text/html; charset=utf-8",
      "cache-control": "no-store",
    },
  });
}
