/* Account bar + share panel for Crab Board. Plain DOM, no build step. */
(() => {
  const cfg = window.__CFG || {};
  const board = cfg.board || "board";
  const esc = (s) =>
    String(s == null ? "" : s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

  const bar = document.createElement("div");
  bar.id = "crab-bar";
  document.body.appendChild(bar);

  const panel = document.createElement("div");
  panel.id = "crab-panel";
  panel.hidden = true;
  document.body.appendChild(panel);

  let meta = null;

  function renderBar() {
    const user = cfg.user;
    const role = (meta && meta.role) || cfg.role || (cfg.view ? "viewer" : "editor");
    const bits = [];
    if (user) {
      bits.push(
        `<span class="crab-who">${user.picture ? `<img class="crab-avatar" src="${esc(user.picture)}" alt="">` : ""}
         <span class="crab-email">${esc(user.email)}</span></span>`,
      );
      bits.push(`<span class="crab-role ${esc(role)}">${esc(role)}</span>`);
    } else {
      bits.push(`<span class="crab-who"><span class="crab-email">Read-only or key access</span></span>`);
      if (role) bits.push(`<span class="crab-role ${esc(role)}">${esc(role)}</span>`);
    }
    bits.push(`<span class="crab-sep"></span>`);
    if (cfg.canShare || (meta && meta.canShare)) {
      bits.push(`<button class="crab-btn primary" id="crab-share" type="button">Share</button>`);
    }
    bits.push(`<a class="crab-btn" href="/">Boards</a>`);
    if (user) bits.push(`<button class="crab-btn" id="crab-out" type="button">Sign out</button>`);
    else bits.push(`<a class="crab-btn" href="/?board=${encodeURIComponent(board)}">Sign in</a>`);
    bar.innerHTML = bits.join("");

    const share = bar.querySelector("#crab-share");
    if (share) share.addEventListener("click", () => togglePanel(true));
    const out = bar.querySelector("#crab-out");
    if (out)
      out.addEventListener("click", async () => {
        await fetch("/api/auth/logout", { method: "POST" });
        location.href = "/";
      });
  }

  async function loadMeta() {
    try {
      const r = await fetch("/api/board/meta?board=" + encodeURIComponent(board), { credentials: "same-origin" });
      if (r.ok) meta = await r.json();
    } catch (e) {}
    renderBar();
  }

  function togglePanel(open) {
    panel.hidden = !open;
    if (open) renderPanel();
  }

  function renderPanel() {
    const m = meta || {};
    const canManage = !!m.canManage;
    const canShare = !!m.canShare;
    const signedIn = !!m.signedIn;
    const members = m.members || [];
    const roleOptions = (selected, includeOwner) =>
      ["owner", "editor", "viewer"]
        .filter((r) => includeOwner || r !== "owner")
        .map((r) => `<option value="${r}"${r === selected ? " selected" : ""}>${r}</option>`)
        .join("");

    if (!signedIn) {
      panel.innerHTML = `<div class="crab-head"><h3>Share “${esc(m.title || board)}”</h3>
        <button class="crab-close" type="button" aria-label="Close">&times;</button></div>
        <div class="crab-body"><p class="crab-hint">Sign in with a Google account to manage who can view or edit this board.</p>
        <p><a class="crab-btn primary" href="/?board=${encodeURIComponent(board)}">Sign in</a></p></div>`;
      wireClose();
      return;
    }

    const list = members
      .map((mm) => {
        const isOwner = mm.role === "owner";
        const control = canManage && !isOwner
          ? `<select data-email="${esc(mm.email)}">${roleOptions(mm.role, false)}</select>
             <button class="crab-btn" data-remove="${esc(mm.email)}" type="button">Remove</button>`
          : `<span class="crab-role ${esc(mm.role)}">${esc(mm.role)}</span>`;
        return `<div class="crab-row">
          ${mm.picture ? `<img class="crab-avatar" src="${esc(mm.picture)}" alt="">` : ""}
          <div class="crab-name"><b>${esc(mm.name || mm.email)}</b><span>${esc(mm.email)}</span></div>
          ${control}
        </div>`;
      })
      .join("");

    panel.innerHTML = `
      <div class="crab-head"><h3>Share “${esc(m.title || board)}”</h3>
        <button class="crab-close" type="button" aria-label="Close">&times;</button></div>
      <div class="crab-body">
        <div class="crab-label">People with access</div>
        ${list || `<p class="crab-hint">Only you, so far.</p>`}
        ${
          canManage
            ? `<div class="crab-label">Invite by email</div>
               <div class="crab-row">
                 <input type="email" id="crab-invite-email" placeholder="name@gmail.com">
                 <select id="crab-invite-role">
                   <option value="viewer">viewer</option>
                   <option value="editor">editor</option>
                 </select>
                 <button class="crab-btn primary" id="crab-invite-add" type="button">Add</button>
               </div>`
            : `<p class="crab-hint">${canShare ? "Only the board owner can change who has access." : "You have view-only access."}</p>`
        }
        ${
          canShare
            ? `<div class="crab-label">Invite link</div>
               <div class="crab-row">
                 <select id="crab-link-role">
                   <option value="viewer">viewer</option>
                   ${canManage ? `<option value="editor">editor</option>` : ""}
                 </select>
                 <button class="crab-btn" id="crab-link-make" type="button">Create link</button>
               </div>
               <div class="crab-linkbox"><input id="crab-link-out" readonly placeholder="no link yet">
                 <button class="crab-btn" id="crab-link-copy" type="button">Copy</button></div>
               <p class="crab-hint">Anyone with the link can join with the role above. Links expire in 14 days.</p>`
            : ""
        }
        <div class="crab-msg" id="crab-msg"></div>
      </div>`;

    wireClose();
    const msg = (t, ok) => {
      const el = panel.querySelector("#crab-msg");
      if (!el) return;
      el.textContent = t;
      el.className = "crab-msg" + (ok ? " ok" : "");
    };

    panel.querySelectorAll("select[data-email]").forEach((sel) => {
      sel.addEventListener("change", async () => {
        const email = sel.getAttribute("data-email");
        const r = await fetch("/api/board/member?board=" + encodeURIComponent(board), {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ email, role: sel.value }),
        });
        const j = await r.json().catch(() => ({}));
        if (r.ok) {
          msg("Saved.", true);
          await loadMeta();
          renderPanel();
        } else msg(j.error || "could not save");
      });
    });

    panel.querySelectorAll("[data-remove]").forEach((btn) => {
      btn.addEventListener("click", async () => {
        const email = btn.getAttribute("data-remove");
        const r = await fetch(
          "/api/board/member?board=" + encodeURIComponent(board) + "&email=" + encodeURIComponent(email),
          { method: "DELETE" },
        );
        const j = await r.json().catch(() => ({}));
        if (r.ok) {
          msg("Removed.", true);
          await loadMeta();
          renderPanel();
        } else msg(j.error || "could not remove");
      });
    });

    const add = panel.querySelector("#crab-invite-add");
    if (add)
      add.addEventListener("click", async () => {
        const email = panel.querySelector("#crab-invite-email").value.trim();
        const role = panel.querySelector("#crab-invite-role").value;
        if (!email) return msg("Type an email first.");
        add.disabled = true;
        const r = await fetch("/api/board/member?board=" + encodeURIComponent(board), {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ email, role }),
        });
        const j = await r.json().catch(() => ({}));
        add.disabled = false;
        if (r.ok) {
          msg("Added " + email + " as " + role + ".", true);
          await loadMeta();
          renderPanel();
        } else msg(j.error || "could not add");
      });

    const make = panel.querySelector("#crab-link-make");
    if (make)
      make.addEventListener("click", async () => {
        const role = panel.querySelector("#crab-link-role").value;
        make.disabled = true;
        const r = await fetch("/api/board/invite?board=" + encodeURIComponent(board), {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ role }),
        });
        const j = await r.json().catch(() => ({}));
        make.disabled = false;
        if (r.ok) {
          panel.querySelector("#crab-link-out").value = j.url;
          msg("Link ready — copy it and send it over.", true);
        } else msg(j.error || "could not create a link");
      });

    const copy = panel.querySelector("#crab-link-copy");
    if (copy)
      copy.addEventListener("click", async () => {
        const inp = panel.querySelector("#crab-link-out");
        if (!inp.value) return msg("Create a link first.");
        try {
          await navigator.clipboard.writeText(inp.value);
          msg("Copied.", true);
        } catch (e) {
          inp.select();
          msg("Press Ctrl/Cmd+C to copy.");
        }
      });
  }

  function wireClose() {
    const c = panel.querySelector(".crab-close");
    if (c) c.addEventListener("click", () => togglePanel(false));
  }

  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && !panel.hidden) togglePanel(false);
  });

  renderBar();
  loadMeta();
})();
