import type { SessionPayload } from "../types";

/**
 * Server-rendered pages: public landing (also the OAuth homepage), privacy
 * policy, the board shell, and the two access-denied screens.
 */

export const esc = (s: unknown): string =>
  String(s == null ? "" : s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" } as Record<string, string>)[c]);

const BASE_CSS = `
@font-face{font-family:Assistant;font-weight:400;font-display:swap;src:url(/Assistant-Regular-PLF2XOGW.woff2) format("woff2")}
@font-face{font-family:Assistant;font-weight:500;font-display:swap;src:url(/Assistant-Medium-DZ25RZU3.woff2) format("woff2")}
@font-face{font-family:Assistant;font-weight:600;font-display:swap;src:url(/Assistant-SemiBold-CZ5MX6FK.woff2) format("woff2")}
@font-face{font-family:Assistant;font-weight:700;font-display:swap;src:url(/Assistant-Bold-ZDZZ6JHA.woff2) format("woff2")}
:root{color-scheme:light dark;--ink:#1b1b1f;--muted:#5c5c5c;--line:#ebebeb;--accent:#6965db;--accent-hover:#5753d0;--accent-ink:#fff;--accent-text:#5753d0;--bg:#fff;--island:#fff;--soft:#f1f0ff;--surface:#ececf4;--input:#868e96;--danger:#c92a2a;--danger-bg:#fff5f5;--danger-line:#ffc9c9;
  --font:Assistant,system-ui,BlinkMacSystemFont,-apple-system,"Segoe UI",Roboto,Helvetica,Arial,sans-serif;
  --ease:cubic-bezier(.16,1,.3,1);
  --shadow:0 0 .93px rgba(0,0,0,.17),0 0 3.13px rgba(0,0,0,.08),0 7px 14px rgba(0,0,0,.05)}
@media(prefers-color-scheme:dark){:root{--ink:#e3e3e8;--muted:#b8b8b8;--line:#3a3a42;--accent:#a8a5ff;--accent-hover:#c0beff;--accent-ink:#232329;--accent-text:#a8a5ff;--bg:#121212;--island:#232329;--soft:#2e2d39;--surface:#2e2d39;--input:#6b6b75;--danger:#ff8383;--danger-bg:#3a2020;--danger-line:#6b2c2c;--shadow:0 0 .93px rgba(0,0,0,.6),0 7px 14px rgba(0,0,0,.3)}}
*{box-sizing:border-box}
body{margin:0;min-height:100vh;min-height:100dvh;display:flex;flex-direction:column;font:16px/1.5 var(--font);color:var(--ink);background:var(--bg)}
a{color:var(--accent-text);text-decoration:none}
a:hover{text-decoration:underline}
a:focus-visible,button:focus-visible,input:focus-visible{outline:2px solid var(--accent);outline-offset:2px}
header{display:flex;align-items:center;justify-content:space-between;gap:16px;padding:12px 20px;border-bottom:1px solid var(--line)}
.brand{display:flex;align-items:center;gap:10px;font-weight:700;font-size:18px;color:var(--ink)}
.brand .mark{width:28px;height:28px;border-radius:8px;background:var(--accent);display:grid;place-items:center;color:var(--accent-ink)}
.brand .mark svg{width:17px;height:17px;stroke:currentColor;fill:none;stroke-width:2;stroke-linecap:round;stroke-linejoin:round}
main{flex:1;width:100%;max-width:720px;margin:0 auto;padding:40px 20px 72px}
h1{font-size:28px;line-height:1.25;margin:0 0 8px;font-weight:700;text-wrap:balance}
h2{font-size:13px;text-transform:uppercase;letter-spacing:.06em;color:var(--muted);margin:36px 0 12px;font-weight:600}
p{margin:0 0 12px;color:var(--ink);text-wrap:pretty}
.lede{color:var(--muted);margin-bottom:24px}
.card{border-radius:12px;padding:20px;background:var(--island);border:1px solid var(--line);box-shadow:var(--shadow)}
.btn{display:inline-flex;align-items:center;justify-content:center;gap:8px;height:36px;border:1px solid transparent;background:var(--surface);color:var(--ink);
  padding:0 16px;border-radius:8px;font:600 14px/1 var(--font);cursor:pointer;text-decoration:none;transition:background .15s}
.btn:hover{background:var(--soft);text-decoration:none}
.btn.primary{background:var(--accent);color:var(--accent-ink)}
.btn.primary:hover{background:var(--accent-hover)}
.btn.ghost{background:transparent;color:var(--muted)}
.btn.ghost:hover{background:var(--soft);color:var(--ink)}
.btn:disabled{opacity:.55;cursor:default}
.row{display:flex;gap:10px;align-items:center;flex-wrap:wrap}
.pill{font-size:12px;font-weight:600;padding:2px 8px;border-radius:999px;background:#ececf4;color:#5c5c5c;text-transform:capitalize}
.avatar{width:28px;height:28px;border-radius:50%;object-fit:cover;background:var(--surface)}
.who{display:flex;align-items:center;gap:10px;font-size:14px;color:var(--muted)}
footer{border-top:1px solid var(--line);padding:16px 20px;color:var(--muted);font-size:14px;display:flex;gap:16px;flex-wrap:wrap}
.note{font-size:14px;color:var(--muted)}
.err{border:1px solid var(--danger-line);background:var(--danger-bg);color:var(--danger);border-radius:8px;padding:12px 14px;font-size:14px;margin-bottom:16px}
@media(max-width:560px){main{padding:28px 16px 56px}h1{font-size:24px}}
@media(prefers-reduced-motion:reduce){*{transition:none!important}}
`;

export const head = (title: string, extra = ""): string => `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${esc(title)}</title><style>${BASE_CSS}${extra}</style></head>`;

const MARK_SVG = `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 20l4-1l10-10l-3-3L5 16z"/><path d="M13.5 7.5l3 3"/></svg>`;

export const brand = `<a class="brand" href="/"><span class="mark">${MARK_SVG}</span>Crab Board</a>`;

export const whoChip = (
  user: { email: string; name?: string; picture?: string } | SessionPayload | null,
  logoutButton = true,
): string => {
  if (!user) return `<div id="who"></div>`;
  return `<div class="who">${
    user.picture ? `<img class="avatar" src="${esc(user.picture)}" alt="">` : ""
  }<span>${esc(user.name || user.email)}</span>${
    logoutButton ? `<button class="btn ghost" id="signout" type="button">Sign out</button>` : ""
  }</div>`;
};

export const LOGOUT_JS = `<script>
document.getElementById("signout")?.addEventListener("click", async () => {
  await fetch("/api/auth/logout", { method: "POST" });
  location.href = "/";
});
</script>`;

