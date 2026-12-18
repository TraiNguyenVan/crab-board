/**
 * Server-rendered pages: public landing (also the OAuth homepage), privacy
 * policy, the board shell, and the two access-denied screens.
 */

const esc = (s) =>
  String(s == null ? "" : s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

const BASE_CSS = `
@font-face{font-family:Assistant;font-weight:400;font-display:swap;src:url(/Assistant-Regular-PLF2XOGW.woff2) format("woff2")}
@font-face{font-family:Assistant;font-weight:500;font-display:swap;src:url(/Assistant-Medium-DZ25RZU3.woff2) format("woff2")}
@font-face{font-family:Assistant;font-weight:600;font-display:swap;src:url(/Assistant-SemiBold-CZ5MX6FK.woff2) format("woff2")}
@font-face{font-family:Assistant;font-weight:700;font-display:swap;src:url(/Assistant-Bold-ZDZZ6JHA.woff2) format("woff2")}
:root{--ink:#1b1b1f;--muted:#5c5c5c;--line:#ebebeb;--accent:#6965db;--accent-hover:#5753d0;--accent-ink:#fff;--bg:#fff;--soft:#f1f0ff;--surface:#ececf4;--input:#ced4da;
  --font:Assistant,system-ui,BlinkMacSystemFont,-apple-system,"Segoe UI",Roboto,Helvetica,Arial,sans-serif;
  --shadow:0 0 .93px rgba(0,0,0,.17),0 0 3.13px rgba(0,0,0,.08),0 7px 14px rgba(0,0,0,.05)}
*{box-sizing:border-box}
body{margin:0;font:16px/1.5 var(--font);color:var(--ink);background:var(--bg)}
a{color:var(--accent);text-decoration:none}
a:hover{text-decoration:underline}
header{display:flex;align-items:center;justify-content:space-between;gap:16px;padding:12px 20px;border-bottom:1px solid var(--line)}
.brand{display:flex;align-items:center;gap:10px;font-weight:700;font-size:18px}
.brand .mark{width:28px;height:28px;border-radius:8px;background:var(--accent);display:grid;place-items:center;color:#fff;font-size:16px}
main{max-width:720px;margin:0 auto;padding:40px 20px 72px}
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
.err{border:1px solid #ffc9c9;background:#fff5f5;color:#c92a2a;border-radius:8px;padding:12px 14px;font-size:14px;margin-bottom:16px}
@media(max-width:560px){main{padding:28px 16px 56px}h1{font-size:24px}.item{flex-wrap:wrap}}
`;

const head = (title, extra = "") => `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${esc(title)}</title><style>${BASE_CSS}${extra}</style></head>`;

const brand = `<span class="brand"><span class="mark">🦀</span>Crab Board</span>`;

const whoChip = (user, logoutButton = true) => {
  if (!user) return `<div id="who"></div>`;
  return `<div class="who">${
    user.picture ? `<img class="avatar" src="${esc(user.picture)}" alt="">` : ""
  }<span>${esc(user.name || user.email)}</span>${
    logoutButton ? `<button class="btn ghost" id="signout" type="button">Sign out</button>` : ""
  }</div>`;
};

const LOGOUT_JS = `<script>
document.getElementById("signout")?.addEventListener("click", async () => {
  await fetch("/api/auth/logout", { method: "POST" });
  location.href = "/";
});
</script>`;

export function landingPage({ user, boards, clientId, error, next }) {
  const list = (boards || [])
    .map(
      (b) => `<div class="item"><div><div class="t">${esc(b.title || b.name)}</div>
      <div class="s">/&#8203;${esc(b.name)}</div></div>
      <div class="row"><span class="pill ${esc(b.role)}">${esc(b.role)}</span>
      <a class="btn" href="/?board=${encodeURIComponent(b.name)}">Open</a></div></div>`,
    )
    .join("");

  const body = user
    ? `<h1>Your boards</h1>
       <p class="lede">Signed in as ${esc(user.email)}. Open a board, or create a new one — you own what you create and decide who can view or edit it.</p>
       ${error ? `<div class="err">${esc(error)}</div>` : ""}
       <div class="list">${list || `<div class="note">No boards yet.</div>`}</div>
       <h2>New board</h2>
       <div class="card"><form id="create" class="row">
         <input type="text" id="bname" placeholder="board-id (a-z, 0-9, dash)" pattern="[a-z0-9][a-z0-9_-]{0,31}" required>
         <input type="text" id="btitle" placeholder="Title (optional)">
         <button class="btn primary" type="submit">Create</button>
       </form><p class="note" id="cmsg" style="margin:10px 0 0"></p></div>`
    : `<h1>Sign in to open a board</h1>
       <p class="lede">Boards are shared with a Google account: whoever you invite sees exactly what you allow — view only, or edit.</p>
       ${error ? `<div class="err">${esc(error)}</div>` : ""}
       <div class="card"><div class="row"><div id="gsi"></div>
       <span class="note">Sign in with the Google account you want on the board.</span></div></div>`;

  const gsiScript = clientId
    ? `<script src="https://accounts.google.com/gsi/client" async defer></script>
<script>
window.addEventListener("load", () => {
  const boot = () => {
    if (!window.google || !google.accounts) return setTimeout(boot, 120);
    google.accounts.id.initialize({
      client_id: ${JSON.stringify(clientId)},
      callback: async (res) => {
        const r = await fetch("/api/auth/google", {
          method: "POST", headers: { "content-type": "application/json" },
          body: JSON.stringify({ credential: res.credential, next: ${JSON.stringify(next || "/")} }),
        });
        if (r.ok) { const j = await r.json(); location.href = j.next || "/"; }
        else { const j = await r.json().catch(() => ({})); alert("Sign-in failed: " + (j.error || r.status)); }
      },
    });
    google.accounts.id.renderButton(document.getElementById("gsi"), {
      theme: "outline", size: "large", text: "signin_with", shape: "pill", logo_alignment: "left",
    });
  };
  boot();
});
</script>`
    : `<script>document.getElementById("gsi").innerHTML = '<span class="err">Google sign-in is not configured yet (missing client id).</span>';</script>`;

  const createScript = user
    ? `<script>
document.getElementById("create")?.addEventListener("submit", async (e) => {
  e.preventDefault();
  const name = document.getElementById("bname").value.trim().toLowerCase();
  const title = document.getElementById("btitle").value.trim();
  const msg = document.getElementById("cmsg");
  msg.textContent = "creating…";
  const r = await fetch("/api/boards", {
    method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ name, title }),
  });
  const j = await r.json().catch(() => ({}));
  if (r.ok) location.href = "/?board=" + encodeURIComponent(name);
  else msg.textContent = j.error || ("failed: " + r.status);
});
</script>`
    : "";

  return `${head("Crab Board")}<body>
<header>${brand}${whoChip(user)}</header>
<main>${body}</main>
<footer><a href="/privacy">Privacy</a><span>Boards live on Cloudflare Workers · free tier</span></footer>
${gsiScript}${createScript}${user ? LOGOUT_JS : ""}</body></html>`;
}

export function privacyPage() {
  return `${head("Privacy · Crab Board")}<body>
<header>${brand}</header>
<main>
<h1>Privacy</h1>
<p class="lede">Short version: this app stores only what it needs to show you a board and to decide who may edit it.</p>
<h2>What is stored</h2>
<p>When you sign in with Google, we receive your Google account id, email address, display name and profile picture. We store those, plus the boards you create, the boards you were invited to, and the role you hold on each (owner, editor, viewer).</p>
<h2>What is not stored</h2>
<p>No password, no access to Gmail, Drive, Calendar or any other Google service. Sign-in is a one-time identity check; the app receives only an id token that says "this is who they are".</p>
<h2>Who can see your boards</h2>
<p>Only accounts you or a co-editor explicitly add, plus anyone holding an invite link you generated. Roles are enforced on the server: a viewer's browser cannot write to a board even if the page is modified.</p>
<h2>Where it runs</h2>
<p>Board content and account records are stored in Cloudflare Durable Objects (Cloudflare, Inc.). Google's sign-in service is used only during sign-in.</p>
<h2>Removal</h2>
<p>Ask the person who invited you to remove your access, or contact <a href="mailto:traipupgmobile@gmail.com">traipupgmobile@gmail.com</a> to have your account record deleted.</p>
</main>
<footer><a href="/">Back to boards</a></footer></body></html>`;
}

export function noAccessPage({ user, board, clientId }) {
  return `${head("No access · Crab Board")}<body>
<header>${brand}${whoChip(user, false)}</header>
<main>
<h1>You don't have access to “${esc(board)}”</h1>
<p class="lede">${user ? `You are signed in as ${esc(user.email)}, but that account is not on this board.` : "This board is private."}</p>
<p>Ask the owner to invite you, or open the invite link they sent. If they sent you a link with a key in it, that key still works on its own.</p>
<div class="row"><a class="btn" href="/">Your boards</a><button class="btn ghost" id="signout" type="button">Sign out</button></div>
</main>
<footer><a href="/privacy">Privacy</a></footer>${LOGOUT_JS}</body></html>`;
}

export function boardPage({ cfg, version }) {
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><title>Board - ${esc(cfg.board)}</title>
<meta name="viewport" content="width=device-width,initial-scale=1">
<link rel="stylesheet" href="/app.css?v=${esc(version)}">
<link rel="stylesheet" href="/crab-ui.css">
<style>
 html,body{margin:0;height:100%;width:100%;overflow:hidden;background:#fff}
  #root{position:fixed;inset:0}
  #hud{display:none}
</style>
<script>window.__CFG = ${JSON.stringify(cfg)};</script>
</head><body><div id="root"></div><div id="hud">connecting</div>
<script src="/app.js?v=${esc(version)}"></script>
<script src="/crab-ui.js"></script></body></html>`;
}
