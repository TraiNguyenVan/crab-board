import type { BoardSummary } from "../../shared/api";
import type { SessionPayload } from "../types";
import { LOGOUT_JS, brand, esc, head, whoChip } from "./shared";

export interface LandingPageArgs {
  user: SessionPayload | null;
  boards?: BoardSummary[];
  owned?: number;
  cap?: number;
  clientId: string;
  error?: string | null;
  next?: string;
}

export function landingPage({ user, boards, owned, cap, clientId, error, next }: LandingPageArgs): string {
  const atCap = typeof cap === "number" && typeof owned === "number" && Number.isFinite(cap) && Number.isFinite(owned) && owned >= cap;
  const list = (boards || [])
    .map((b) => {
      const data = `data-board="${esc(b.name)}" data-title="${esc(b.title || b.name)}"`;
      const actions =
        b.role === "owner"
          ? `<button class="btn ghost" type="button" data-act="rename" ${data}>Rename</button>
             <button class="btn ghost danger" type="button" data-act="delete" ${data}>Delete</button>`
          : `<button class="btn ghost" type="button" data-act="leave" ${data}>Leave</button>`;
      return `<div class="item"><div><div class="t">${esc(b.title || b.name)}</div>
      <div class="s">/&#8203;${esc(b.name)}</div></div>
      <div class="row"><span class="pill ${esc(b.role)}">${esc(b.role)}</span>${actions}
      <a class="btn" href="/?board=${encodeURIComponent(b.name)}">Open</a></div></div>`;
    })
    .join("");

  const body = user
    ? `<h1>Your boards</h1>
       <p class="lede">Signed in as ${esc(user.email)}. Open a board, or create a new one — you own what you create and decide who can view or edit it.</p>
       ${error ? `<div class="err">${esc(error)}</div>` : ""}
       <div class="list">${list || `<div class="note">No boards yet.</div>`}</div>
       <h2>New board${Number.isFinite(cap) ? ` · ${owned || 0} of ${cap} used` : ""}</h2>
       <div class="card"><form id="create" class="row">
         <input type="text" id="bname" placeholder="board-id (a-z, 0-9, dash)" pattern="[a-z0-9][a-z0-9_-]{0,31}" required${atCap ? " disabled" : ""}>
         <input type="text" id="btitle" placeholder="Title (optional)"${atCap ? " disabled" : ""}>
         <button class="btn primary" type="submit"${atCap ? " disabled" : ""}>Create</button>
       </form><p class="note" id="cmsg" style="margin:10px 0 0">${atCap ? "You have reached the board limit. Delete a board to free a slot." : ""}</p></div>
       <dialog id="act"><form method="dialog" id="actform">
         <h3 id="acth"></h3><div id="actbody"></div>
         <p class="note" id="acterr" style="color:#c92a2a;margin:10px 0 0"></p>
         <div class="row"><button class="btn ghost" type="button" id="actcancel">Cancel</button>
         <button class="btn primary" type="submit" id="actgo">OK</button></div>
       </form></dialog>`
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

  const manageScript = user
    ? `<script>
(() => {
  const dlg = document.getElementById("act");
  if (!dlg) return;
  const $ = (id) => document.getElementById(id);
  const me = ${JSON.stringify(user.email)};
  const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  let cur = null;
  const open = (act, board, title) => {
    cur = { act, board, title };
    $("acterr").textContent = "";
    const go = $("actgo");
    go.disabled = false;
    go.className = "btn primary";
    if (act === "rename") {
      $("acth").textContent = "Rename board";
      $("actbody").innerHTML = '<input type="text" id="actin" maxlength="80" value="' + esc(title) + '" aria-label="Board title">';
      go.textContent = "Save";
    } else if (act === "leave") {
      $("acth").textContent = "Leave board?";
      $("actbody").innerHTML = "<p>You will lose access to <b>" + esc(title) + "</b> until someone invites you again.</p>";
      go.textContent = "Leave";
    } else {
      $("acth").textContent = "Delete board?";
      $("actbody").innerHTML = "<p>This permanently deletes <b>" + esc(title) + "</b>, its drawing and its history for everyone. It cannot be undone.</p>" +
        '<p>Type <code>' + esc(board) + '</code> to confirm.</p><input type="text" id="actin" autocomplete="off" aria-label="Board id">';
      go.textContent = "Delete forever";
      go.className = "btn danger";
      go.disabled = true;
      $("actin").addEventListener("input", () => { go.disabled = $("actin").value !== board; });
    }
    dlg.showModal();
    const i = $("actin");
    if (i) i.focus();
  };
  document.querySelectorAll("[data-act]").forEach((b) =>
    b.addEventListener("click", () => open(b.dataset.act, b.dataset.board, b.dataset.title)),
  );
  $("actcancel").addEventListener("click", () => dlg.close());
  $("actform").addEventListener("submit", async (e) => {
    e.preventDefault();
    if (!cur) return;
    const q = "?board=" + encodeURIComponent(cur.board);
    const json = { "content-type": "application/json" };
    let r;
    $("actgo").disabled = true;
    try {
      if (cur.act === "rename") r = await fetch("/api/board/rename" + q, { method: "POST", headers: json, body: JSON.stringify({ title: $("actin").value }) });
      else if (cur.act === "leave") r = await fetch("/api/board/member" + q + "&email=" + encodeURIComponent(me), { method: "DELETE" });
      else r = await fetch("/api/board/delete" + q, { method: "POST", headers: json, body: JSON.stringify({ confirm: $("actin").value }) });
    } catch (err) {
      $("acterr").textContent = "Network error, try again.";
      $("actgo").disabled = false;
      return;
    }
    if (r.ok) return location.reload();
    const j = await r.json().catch(() => ({}));
    $("acterr").textContent = j.error || "Failed (" + r.status + ")";
    $("actgo").disabled = false;
  });
})();
</script>`
    : "";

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
${gsiScript}${createScript}${manageScript}${user ? LOGOUT_JS : ""}</body></html>`;
}

