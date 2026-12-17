/**
 * Server-rendered pages: public landing (also the OAuth homepage), privacy
 * policy, the board shell, and the two access-denied screens.
 */

const esc = (s) =>
  String(s == null ? "" : s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

const BASE_CSS = `
:root{--ink:#1b1d21;--muted:#6b7280;--line:#e5e7eb;--accent:#5b57d1;--accent-ink:#fff;--bg:#fff;--soft:#f8f8fb}
*{box-sizing:border-box}
body{margin:0;font:15px/1.5 system-ui,-apple-system,"Segoe UI",Roboto,sans-serif;color:var(--ink);background:var(--bg)}
a{color:var(--accent);text-decoration:none}
a:hover{text-decoration:underline}
header{display:flex;align-items:center;justify-content:space-between;gap:16px;padding:18px 22px;border-bottom:1px solid var(--line)}
.brand{display:flex;align-items:center;gap:10px;font-weight:650;letter-spacing:-.01em;font-size:16px}
.brand .mark{width:26px;height:26px;border-radius:8px;background:linear-gradient(135deg,#5b57d1,#8b5cf6);display:grid;place-items:center;color:#fff;font-size:15px}
main{max-width:760px;margin:0 auto;padding:34px 22px 64px}
h1{font-size:23px;letter-spacing:-.02em;margin:0 0 8px;font-weight:650}
h2{font-size:14px;text-transform:uppercase;letter-spacing:.08em;color:var(--muted);margin:34px 0 12px;font-weight:600}
p{margin:0 0 12px;color:#333}
.lede{color:var(--muted);margin-bottom:26px}
.card{border:1px solid var(--line);border-radius:12px;padding:18px;background:var(--soft)}
.btn{display:inline-flex;align-items:center;gap:8px;border:1px solid var(--line);background:#fff;color:var(--ink);
 padding:9px 14px;border-radius:9px;font:inherit;font-weight:550;cursor:pointer}
.btn:hover{background:#f3f4f6}
.btn.primary{background:var(--accent);border-color:var(--accent);color:var(--accent-ink)}
.btn.primary:hover{filter:brightness(1.06)}
.btn.ghost{border-color:transparent;color:var(--muted)}
.btn:disabled{opacity:.5;cursor:default}
.row{display:flex;gap:10px;align-items:center;flex-wrap:wrap}
input[type=text],input[type=email],select{border:1px solid var(--line);border-radius:9px;padding:9px 11px;font:inherit;background:#fff;min-width:0}
input:focus,select:focus{outline:2px solid #c7c5f4;outline-offset:1px;border-color:#a9a6ee}
.list{display:flex;flex-direction:column;gap:8px}
.item{display:flex;align-items:center;justify-content:space-between;gap:12px;border:1px solid var(--line);border-radius:10px;padding:12px 14px;background:#fff}
.item .t{font-weight:600}
.item .s{color:var(--muted);font-size:13px}
.pill{font-size:12px;font-weight:600;padding:2px 8px;border-radius:999px;background:#eef2ff;color:#4338ca;text-transform:capitalize}
.pill.viewer{background:#f1f5f9;color:#475569}
.pill.editor{background:#ecfdf5;color:#047857}
.pill.owner{background:#fef3c7;color:#92400e}
.avatar{width:30px;height:30px;border-radius:50%;object-fit:cover;background:#e5e7eb}
.who{display:flex;align-items:center;gap:9px;font-size:13px;color:var(--muted)}
footer{border-top:1px solid var(--line);padding:18px 22px;color:var(--muted);font-size:13px;display:flex;gap:16px;flex-wrap:wrap}
.note{font-size:13px;color:var(--muted)}
.err{border:1px solid #fecaca;background:#fef2f2;color:#991b1b;border-radius:10px;padding:12px 14px;font-size:14px}
`;

const head = (title, extra = "") => `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${esc(title)}</title><style>${BASE_CSS}${extra}</style></head>`;

const brand = `<span class="brand"><span class="mark">🐴</span>Crab Board</span>`;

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
 #hud{position:fixed;right:12px;bottom:12px;z-index:50;font:12px/1.4 system-ui,sans-serif;
      color:#868e96;background:#fff;border:1px solid #e9ecef;padding:3px 9px;border-radius:6px}
 #hud.ro{color:#c92a2a;border-color:#ffc9c9}
 #hud.off{color:#e8590c;border-color:#ffd8a8}
</style>
<script>window.__CFG = ${JSON.stringify(cfg)};</script>
</head><body><div id="root"></div><div id="hud">connecting</div>
<script src="/app.js?v=${esc(version)}"></script>
<script src="/crab-ui.js"></script></body></html>`;
}
