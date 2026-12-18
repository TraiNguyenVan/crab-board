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
:root{--ink:#1b1b1f;--muted:#5c5c5c;--line:#ebebeb;--accent:#6965db;--accent-hover:#5753d0;--accent-ink:#fff;--bg:#fff;--soft:#f1f0ff;--surface:#ececf4;--input:#ced4da;
  --font:Assistant,system-ui,BlinkMacSystemFont,-apple-system,"Segoe UI",Roboto,Helvetica,Arial,sans-serif;
  --shadow:0 0 .93px rgba(0,0,0,.17),0 0 3.13px rgba(0,0,0,.08),0 7px 14px rgba(0,0,0,.05)}
*{box-sizing:border-box}
body{margin:0;min-height:100vh;display:flex;flex-direction:column;font:16px/1.5 var(--font);color:var(--ink);background:var(--bg)}
a{color:var(--accent);text-decoration:none}
a:hover{text-decoration:underline}
header{display:flex;align-items:center;justify-content:space-between;gap:16px;padding:12px 20px;border-bottom:1px solid var(--line)}
.brand{display:flex;align-items:center;gap:10px;font-weight:700;font-size:18px}
.brand .mark{width:28px;height:28px;border-radius:8px;background:var(--accent);display:grid;place-items:center;color:#fff;font-size:16px}
main{flex:1;width:100%;max-width:720px;margin:0 auto;padding:40px 20px 72px}
h1{font-size:28px;line-height:1.25;margin:0 0 8px;font-weight:700}
h2{font-size:13px;text-transform:uppercase;letter-spacing:.06em;color:var(--muted);margin:36px 0 12px;font-weight:600}
p{margin:0 0 12px;color:#333}
.lede{color:var(--muted);margin-bottom:24px}
.card{border-radius:12px;padding:20px;background:#fff;border:1px solid var(--line);box-shadow:var(--shadow)}
.btn{display:inline-flex;align-items:center;justify-content:center;gap:8px;height:36px;border:1px solid transparent;background:var(--surface);color:var(--ink);
  padding:0 16px;border-radius:8px;font:600 14px/1 var(--font);cursor:pointer;text-decoration:none}
.btn:hover{background:var(--soft);text-decoration:none}
.btn.primary{background:var(--accent);color:var(--accent-ink)}
.btn.primary:hover{background:var(--accent-hover)}
.btn.ghost{background:transparent;color:var(--muted)}
.btn.ghost:hover{background:var(--soft);color:var(--ink)}
.btn:disabled{opacity:.5;cursor:default}
.btn:focus-visible{outline:2px solid var(--accent);outline-offset:1px}
.row{display:flex;gap:10px;align-items:center;flex-wrap:wrap}
input[type=text],input[type=email],select{height:36px;border:1px solid var(--input);border-radius:8px;padding:0 12px;font:inherit;font-size:14px;background:#fff;color:var(--ink);min-width:0}
input:focus,select:focus{outline:2px solid var(--accent);outline-offset:-1px;border-color:transparent}
.list{display:flex;flex-direction:column;gap:8px}
.item{display:flex;align-items:center;justify-content:space-between;gap:12px;border:1px solid var(--line);border-radius:12px;padding:12px 16px;background:#fff;box-shadow:var(--shadow)}
.item .t{font-weight:600}
.item .s{color:var(--muted);font-size:14px}
.pill{font-size:12px;font-weight:600;padding:2px 8px;border-radius:999px;background:#ececf4;color:#5c5c5c;text-transform:capitalize}
.pill.viewer{background:#ececf4;color:#5c5c5c}
.pill.editor{background:#d3f9d8;color:#2b8a3e}
.pill.owner{background:#e0dfff;color:#403e6a}
.avatar{width:28px;height:28px;border-radius:50%;object-fit:cover;background:var(--surface)}
.who{display:flex;align-items:center;gap:10px;font-size:14px;color:var(--muted)}
footer{border-top:1px solid var(--line);padding:16px 20px;color:var(--muted);font-size:14px;display:flex;gap:16px;flex-wrap:wrap}
.note{font-size:14px;color:var(--muted)}
.btn.danger{background:#e03131;color:#fff}
.btn.danger:hover{background:#c92a2a}
.btn.ghost.danger{background:transparent;color:#c92a2a}
.btn.ghost.danger:hover{background:#fff5f5}
.btn.danger:disabled{background:#e03131}
dialog{border:1px solid var(--line);border-radius:12px;padding:20px;box-shadow:var(--shadow);width:min(440px,calc(100vw - 32px));color:var(--ink)}
dialog::backdrop{background:rgba(0,0,0,.35)}
dialog h3{margin:0 0 8px;font-size:18px}
dialog input[type=text]{width:100%}
dialog .row{justify-content:flex-end;margin-top:16px}
dialog code{background:var(--surface);border-radius:4px;padding:1px 6px}
.err{border:1px solid #ffc9c9;background:#fff5f5;color:#c92a2a;border-radius:8px;padding:12px 14px;font-size:14px;margin-bottom:16px}
@media(max-width:560px){main{padding:28px 16px 56px}h1{font-size:24px}.item{flex-wrap:wrap}}
`;

export const head = (title: string, extra = ""): string => `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${esc(title)}</title><style>${BASE_CSS}${extra}</style></head>`;

export const brand = `<span class="brand"><span class="mark">🦀</span>Crab Board</span>`;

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

