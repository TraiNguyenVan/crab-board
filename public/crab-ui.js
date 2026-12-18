/* Account menu + share dialog for Crab Board. Plain DOM, no build step, no dependencies. */
(() => {
  const cfg = window.__CFG || {};
  const board = cfg.board || "board";
  const esc = (s) =>
    String(s == null ? "" : s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

  // ---------------------------------------------------------------- icons (outline, Tabler-style)
  const ico = (d) => `<svg viewBox="0 0 24 24" aria-hidden="true">${d}</svg>`;
  const ICON = {
    share: ico('<path d="M8 7a4 4 0 1 0 8 0a4 4 0 0 0 -8 0"/><path d="M6 21v-2a4 4 0 0 1 4 -4h3.5"/><path d="M16 19h6"/><path d="M19 16v6"/>'),
    close: ico('<path d="M18 6l-12 12"/><path d="M6 6l12 12"/>'),
    copy: ico('<path d="M7 9.667a2.667 2.667 0 0 1 2.667 -2.667h8.666a2.667 2.667 0 0 1 2.667 2.667v8.666a2.667 2.667 0 0 1 -2.667 2.667h-8.666a2.667 2.667 0 0 1 -2.667 -2.667z"/><path d="M4.012 16.737a2.005 2.005 0 0 1 -1.012 -1.737v-10c0 -1.1 .9 -2 2 -2h10c.75 0 1.158 .385 1.5 1"/>'),
    link: ico('<path d="M9 15l6 -6"/><path d="M11 6l.463 -.536a5 5 0 0 1 7.071 7.072l-.534 .464"/><path d="M13 18l-.397 .534a5.068 5.068 0 0 1 -7.127 0a4.972 4.972 0 0 1 0 -7.071l.524 -.463"/>'),
    trash: ico('<path d="M4 7l16 0"/><path d="M10 11l0 6"/><path d="M14 11l0 6"/><path d="M5 7l1 12a2 2 0 0 0 2 2h8a2 2 0 0 0 2 -2l1 -12"/><path d="M9 7v-3a1 1 0 0 1 1 -1h4a1 1 0 0 1 1 1v3"/>'),
    boards: ico('<path d="M4 4h6v8h-6z"/><path d="M4 16h6v4h-6z"/><path d="M14 12h6v8h-6z"/><path d="M14 4h6v4h-6z"/>'),
    logout: ico('<path d="M14 8v-2a2 2 0 0 0 -2 -2h-7a2 2 0 0 0 -2 2v12a2 2 0 0 0 2 2h7a2 2 0 0 0 2 -2v-2"/><path d="M9 12h12l-3 -3"/><path d="M18 15l3 -3"/>'),
    login: ico('<path d="M15 8v-2a2 2 0 0 0 -2 -2h-7a2 2 0 0 0 -2 2v12a2 2 0 0 0 2 2h7a2 2 0 0 0 2 -2v-2"/><path d="M21 12h-13l3 -3"/><path d="M11 15l-3 -3"/>'),
    check: ico('<path d="M5 12l5 5l10 -10"/>'),
  };

  // ---------------------------------------------------------------- Excalidraw theme -> .crab-dark
  const root = document.documentElement;
  let themeEl = null;
  const syncTheme = () => root.classList.toggle("crab-dark", !!(themeEl && themeEl.classList.contains("theme--dark")));
  const attachTheme = () => {
    const el = document.querySelector(".excalidraw");
    if (!el || el === themeEl) return !!el;
    themeEl = el;
    new MutationObserver(syncTheme).observe(el, { attributes: true, attributeFilter: ["class"] });
    syncTheme();
    return true;
  };
  if (!attachTheme()) {
    // Excalidraw mounts a moment after the scripts load.
    const wait = new MutationObserver(() => {
      if (attachTheme()) wait.disconnect();
    });
    wait.observe(document.body, { childList: true, subtree: true });
  }

  // ---------------------------------------------------------------- avatars
  const PALETTE = ["#6965db", "#e03131", "#2f9e44", "#1971c2", "#f08c00", "#9c36b5", "#0c8599", "#d6336c"];
  const colorFor = (s) => {
    let h = 0;
    for (const ch of String(s || "?")) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
    return PALETTE[h % PALETTE.length];
  };
  const initials = (u) => {
    const base = String((u && (u.name || u.email)) || "?").split("@")[0].trim();
    const parts = base.split(/[\s._-]+/).filter(Boolean);
    return ((parts[0] || "?")[0] + (parts.length > 1 ? parts[1][0] : "")).slice(0, 2);
  };
  const avatar = (u, large) =>
    `<span class="crab-av${large ? " lg" : ""}" style="background:${colorFor(u && (u.email || u.name))}">${esc(initials(u))}${
      u && u.picture
        ? `<img src="${esc(u.picture)}" alt="" referrerpolicy="no-referrer" onerror="this.remove()">`
        : ""
    }</span>`;

  // ---------------------------------------------------------------- connection status (read from #hud)
  const hud = document.getElementById("hud");
  const readStatus = () => {
    const text = ((hud && hud.textContent) || "").trim().toLowerCase();
    const cls = hud ? hud.classList : { contains: () => false };
    if (cls.contains("off") || text === "reconnecting") return { k: "off", label: "Reconnecting…" };
    if (cls.contains("ro") || text === "read-only") return { k: "ro", label: "Read-only" };
    if (text === "error") return { k: "err", label: "Connection error" };
    if (text === "live" || text === "synced" || text === "saved") return { k: "ok", label: text === "saved" ? "Saved" : "Live" };
    return { k: "idle", label: "Connecting…" };
  };
  if (hud) {
    new MutationObserver(() => paintStatus()).observe(hud, { childList: true, characterData: true, subtree: true, attributes: true, attributeFilter: ["class"] });
  }

  // ---------------------------------------------------------------- shell
  const top = document.createElement("div");
  top.id = "crab-top";
  document.body.appendChild(top);

  const overlay = document.createElement("div");
  overlay.className = "crab-overlay";
  overlay.hidden = true;
  document.body.appendChild(overlay);

  const toasts = document.createElement("div");
  toasts.id = "crab-toasts";
  toasts.setAttribute("role", "status");
  toasts.setAttribute("aria-live", "polite");
  document.body.appendChild(toasts);

  // Sit just left of whatever Excalidraw draws in its own top-right corner (the Library
  // button); fall back to the screen edge when there is nothing there (e.g. view-only boards).
  let fitQueued = false;
  const fitTop = () => {
    fitQueued = false;
    const wrap = document.querySelector(".layer-ui__wrapper__top-right");
    let left = Infinity;
    if (wrap) {
      for (const c of wrap.children) {
        const r = c.getBoundingClientRect();
        if (r.width > 0 && r.height > 0 && r.left < left) left = r.left;
      }
    }
    const right = left === Infinity ? 16 : Math.max(16, Math.round(window.innerWidth - left + 12));
    top.style.right = right + "px";
  };
  const queueFit = () => {
    if (!fitQueued) {
      fitQueued = true;
      requestAnimationFrame(fitTop);
    }
  };
  new MutationObserver(queueFit).observe(document.body, { childList: true, subtree: true });
  window.addEventListener("resize", queueFit);

  let meta = null;
  let menuOpen = false;

  const toast = (text, kind) => {
    const el = document.createElement("div");
    el.className = "crab-toast" + (kind === "err" ? " err" : "");
    el.textContent = text;
    toasts.appendChild(el);
    setTimeout(() => el.remove(), kind === "err" ? 5000 : 2800);
  };

  const roleOf = () => (meta && meta.role) || cfg.role || (cfg.view ? "viewer" : "editor");
  const canShare = () => !!(cfg.canShare || (meta && meta.canShare));
  // a signed-in member who is not the owner may leave (key-link guests have nothing to leave)
  const canLeave = () => !!(cfg.user && meta && meta.signedIn && meta.role && meta.role !== "owner");

  async function leaveBoard() {
    if (!confirm("Leave this board? You will lose access until someone invites you again.")) return;
    const r = await fetch(
      "/api/board/member?board=" + encodeURIComponent(board) + "&email=" + encodeURIComponent(cfg.user.email),
      { method: "DELETE" },
    );
    if (r.ok) location.href = "/";
    else toast(((await r.json().catch(() => ({}))).error) || "Could not leave.", "err");
  }

  // ---------------------------------------------------------------- top-right group
  function renderTop() {
    const user = cfg.user;
    const role = roleOf();
    const st = readStatus();
    const who = user || { name: "Guest", email: "guest" };

    top.innerHTML = `
      ${canShare() ? `<button class="crab-btn primary share" id="crab-share" type="button" aria-label="Share board">${ICON.share}<span class="crab-label-text">Share</span></button>` : ""}
      <div style="position:relative">
        <button class="crab-avatar-btn" id="crab-acct" type="button" aria-haspopup="menu" aria-expanded="${menuOpen}" title="${esc(st.label)}">
          ${avatar(who)}<span class="crab-dot ${st.k}" id="crab-dot"></span>
        </button>
        <div class="crab-menu" id="crab-menu" role="menu" ${menuOpen ? "" : "hidden"}>
          <div class="crab-menu-head">
            ${avatar(who, true)}
            <div class="crab-name">
              <b>${esc(user ? user.name || user.email : "Guest")}</b>
              <span class="crab-sub">${esc(user ? user.email : "Key link access")}</span>
            </div>
          </div>
          <div class="crab-menu-meta">
            <span class="crab-status"><span class="crab-dot ${st.k}" id="crab-dot2"></span><span id="crab-status-text">${esc(st.label)}</span></span>
            ${role ? `<span class="crab-role ${esc(role)}">${esc(role)}</span>` : ""}
          </div>
          <div class="crab-sep"></div>
          <a class="crab-menu-item" role="menuitem" href="/">${ICON.boards}<span>Boards</span></a>
          ${canLeave() ? `<button class="crab-menu-item" role="menuitem" id="crab-leave" type="button">${ICON.logout}<span>Leave board</span></button>` : ""}
          ${
            user
              ? `<button class="crab-menu-item" role="menuitem" id="crab-out" type="button">${ICON.logout}<span>Sign out</span></button>`
              : `<a class="crab-menu-item" role="menuitem" href="/?board=${encodeURIComponent(board)}">${ICON.login}<span>Sign in</span></a>`
          }
        </div>
      </div>`;

    const share = top.querySelector("#crab-share");
    if (share) share.addEventListener("click", () => openDialog());
    top.querySelector("#crab-acct").addEventListener("click", (e) => {
      e.stopPropagation();
      setMenu(!menuOpen);
    });
    const leave = top.querySelector("#crab-leave");
    if (leave) leave.addEventListener("click", leaveBoard);
    const out = top.querySelector("#crab-out");
    if (out)
      out.addEventListener("click", async () => {
        await fetch("/api/auth/logout", { method: "POST" });
        location.href = "/";
      });
  }

  function paintStatus() {
    const st = readStatus();
    const acct = top.querySelector("#crab-acct");
    if (!acct) return;
    acct.title = st.label;
    for (const id of ["crab-dot", "crab-dot2"]) {
      const d = top.querySelector("#" + id);
      if (d) d.className = "crab-dot " + st.k;
    }
    const t = top.querySelector("#crab-status-text");
    if (t) t.textContent = st.label;
    if (st.k === "off") checkGone();
  }

  // Excalidraw reconnects on its own when the socket drops. If the board was deleted (or our
  // access removed) the meta call now says so; show a notice instead of an endless reconnect.
  let goneTimer = null;
  function checkGone() {
    if (goneTimer || !cfg.user) return;
    goneTimer = setTimeout(async () => {
      goneTimer = null;
      try {
        const r = await fetch("/api/board/meta?board=" + encodeURIComponent(board), { credentials: "same-origin" });
        if (r.status === 403 || r.status === 404 || r.status === 401) showGone();
      } catch (e) {}
    }, 1500);
  }
  function showGone() {
    if (document.getElementById("crab-gone")) return;
    const g = document.createElement("div");
    g.id = "crab-gone";
    g.className = "crab-gone";
    g.innerHTML = `<div class="crab-dialog" role="alertdialog" aria-modal="true"><div class="crab-dialog-body">
      <h3>This board is gone</h3>
      <p class="crab-hint">It was deleted, or your access to it was removed.</p>
      <p><a class="crab-btn primary" href="/">${ICON.boards}Your boards</a></p></div></div>`;
    document.body.appendChild(g);
  }

  function setMenu(open) {
    menuOpen = open;
    const menu = top.querySelector("#crab-menu");
    const acct = top.querySelector("#crab-acct");
    if (menu) menu.hidden = !open;
    if (acct) acct.setAttribute("aria-expanded", String(open));
  }
  document.addEventListener("click", (e) => {
    if (menuOpen && !top.contains(e.target)) setMenu(false);
  });

  async function loadMeta() {
    try {
      const r = await fetch("/api/board/meta?board=" + encodeURIComponent(board), { credentials: "same-origin" });
      if (r.ok) {
        meta = await r.json();
        if (meta.title) document.title = meta.title + " · Crab Board";
      }
    } catch (e) {}
    const wasOpen = menuOpen;
    renderTop();
    if (wasOpen) setMenu(true);
  }

  // ---------------------------------------------------------------- share dialog
  function openDialog() {
    setMenu(false);
    overlay.hidden = false;
    renderDialog();
    const d = overlay.querySelector(".crab-dialog");
    if (d) d.focus();
  }
  function closeDialog() {
    overlay.hidden = true;
    overlay.innerHTML = "";
  }
  overlay.addEventListener("mousedown", (e) => {
    if (e.target === overlay) closeDialog();
  });
  document.addEventListener("keydown", (e) => {
    if (e.key !== "Escape") return;
    if (!overlay.hidden) closeDialog();
    else if (menuOpen) setMenu(false);
  });

  const frame = (title, bodyHtml) => `
    <div class="crab-dialog" role="dialog" aria-modal="true" aria-label="Share ${esc(title)}" tabindex="-1">
      <div class="crab-dialog-head"><h3>Share “${esc(title)}”</h3>
        <button class="crab-icon-btn" id="crab-close" type="button" aria-label="Close" title="Close">${ICON.close}</button></div>
      <div class="crab-dialog-body">${bodyHtml}</div>
    </div>`;

  function renderDialog() {
    const m = meta || {};
    const canManage = !!m.canManage;
    const canShareNow = !!m.canShare;
    const signedIn = !!m.signedIn;
    const members = m.members || [];
    const title = m.title || board;
    const roleOptions = (selected, includeOwner) =>
      ["owner", "editor", "viewer"]
        .filter((r) => includeOwner || r !== "owner")
        .map((r) => `<option value="${r}"${r === selected ? " selected" : ""}>${r}</option>`)
        .join("");

    if (!signedIn) {
      overlay.innerHTML = frame(
        title,
        `<p class="crab-hint">Sign in with a Google account to manage who can view or edit this board.</p>
         <p><a class="crab-btn primary" href="/?board=${encodeURIComponent(board)}">${ICON.login}Sign in</a></p>`,
      );
      wireClose();
      return;
    }

    const list = members
      .map((mm) => {
        const isOwner = mm.role === "owner";
        const control =
          canManage && !isOwner
            ? `<select data-email="${esc(mm.email)}" aria-label="Role for ${esc(mm.email)}">${roleOptions(mm.role, false)}</select>
               <button class="crab-icon-btn danger" data-remove="${esc(mm.email)}" type="button" aria-label="Remove ${esc(mm.email)}" title="Remove">${ICON.trash}</button>`
            : `<span class="crab-role ${esc(mm.role)}">${esc(mm.role)}</span>`;
        return `<div class="crab-row">
          ${avatar(mm)}
          <div class="crab-name"><b>${esc(mm.name || mm.email)}</b><span class="crab-sub">${esc(mm.email)}</span></div>
          ${control}
        </div>`;
      })
      .join("");

    overlay.innerHTML = frame(
      title,
      `${
        canManage
          ? `<div class="crab-label" style="margin-top:14px">Board title</div>
             <div class="crab-row">
               <input type="text" id="crab-title" maxlength="80" value="${esc(title)}" aria-label="Board title" autocomplete="off" style="flex:1">
               <button class="crab-btn" id="crab-title-save" type="button">Save</button>
             </div>`
          : ""
      }
       <div class="crab-label" style="margin-top:14px">People with access</div>
       ${list || `<p class="crab-hint">Only you, so far.</p>`}
       ${
         canManage
           ? `<div class="crab-label">Invite by email</div>
              <div class="crab-row">
                <input type="email" id="crab-invite-email" placeholder="name@gmail.com" autocomplete="off">
                <select id="crab-invite-role" aria-label="Role"><option value="viewer">viewer</option><option value="editor">editor</option></select>
                <button class="crab-btn primary" id="crab-invite-add" type="button">Add</button>
              </div>`
           : `<p class="crab-hint">${canShareNow ? "Only the board owner can change who has access." : "You have view-only access."}</p>`
       }
       ${
         canShareNow
           ? `<div class="crab-label">Invite link</div>
              <div class="crab-row">
                <select id="crab-link-role" aria-label="Link role"><option value="viewer">viewer</option>${canManage ? `<option value="editor">editor</option>` : ""}</select>
                <button class="crab-btn outline" id="crab-link-make" type="button">${ICON.link}Create link</button>
              </div>
              <div class="crab-row">
                <input class="crab-link" id="crab-link-out" readonly placeholder="No link yet" aria-label="Invite link">
                <button class="crab-btn" id="crab-link-copy" type="button">${ICON.copy}Copy</button>
              </div>
              <p class="crab-hint">Anyone with the link can join with the role above. Links expire in 14 days.</p>`
           : ""
       }`,
    );

    const zone = canManage
      ? `<div class="crab-danger-zone"><div class="crab-label">Danger zone</div>
           <div class="crab-row"><span class="crab-hint" style="flex:1;margin:0">Permanently delete this board and its history.</span>
           <button class="crab-btn danger" id="crab-delete" type="button">${ICON.trash}Delete board…</button></div></div>`
      : canLeave()
        ? `<div class="crab-danger-zone"><div class="crab-row"><span class="crab-hint" style="flex:1;margin:0">Stop seeing this board in your list.</span>
           <button class="crab-btn" id="crab-leave-btn" type="button">${ICON.logout}Leave board</button></div></div>`
        : "";
    const bodyEl = overlay.querySelector(".crab-dialog-body");
    if (bodyEl && zone) bodyEl.insertAdjacentHTML("beforeend", zone);

    wireClose();
    const q = (sel) => overlay.querySelector(sel);

    const save = q("#crab-title-save");
    if (save) {
      const doSave = async () => {
        const title = q("#crab-title").value.trim();
        if (!title) return toast("Title cannot be empty.", "err");
        save.disabled = true;
        const r = await fetch("/api/board/rename?board=" + encodeURIComponent(board), {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ title }),
        });
        const j = await r.json().catch(() => ({}));
        save.disabled = false;
        if (r.ok) {
          toast("Renamed.");
          await loadMeta();
          renderDialog();
        } else toast(j.error || "Could not rename.", "err");
      };
      save.addEventListener("click", doSave);
      q("#crab-title").addEventListener("keydown", (e) => {
        if (e.key === "Enter") doSave();
      });
    }
    const del = q("#crab-delete");
    if (del) del.addEventListener("click", renderDelete);
    const lv = q("#crab-leave-btn");
    if (lv) lv.addEventListener("click", leaveBoard);

    overlay.querySelectorAll("select[data-email]").forEach((sel) => {
      sel.addEventListener("change", async () => {
        const email = sel.getAttribute("data-email");
        const r = await fetch("/api/board/member?board=" + encodeURIComponent(board), {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ email, role: sel.value }),
        });
        const j = await r.json().catch(() => ({}));
        if (r.ok) {
          toast("Saved.");
          await loadMeta();
          renderDialog();
        } else toast(j.error || "Could not save.", "err");
      });
    });

    overlay.querySelectorAll("[data-remove]").forEach((btn) => {
      btn.addEventListener("click", async () => {
        const email = btn.getAttribute("data-remove");
        const r = await fetch(
          "/api/board/member?board=" + encodeURIComponent(board) + "&email=" + encodeURIComponent(email),
          { method: "DELETE" },
        );
        const j = await r.json().catch(() => ({}));
        if (r.ok) {
          toast("Removed " + email + ".");
          await loadMeta();
          renderDialog();
        } else toast(j.error || "Could not remove.", "err");
      });
    });

    const add = q("#crab-invite-add");
    if (add) {
      const doAdd = async () => {
        const email = q("#crab-invite-email").value.trim();
        const role = q("#crab-invite-role").value;
        if (!email) return toast("Type an email first.", "err");
        add.disabled = true;
        const r = await fetch("/api/board/member?board=" + encodeURIComponent(board), {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ email, role }),
        });
        const j = await r.json().catch(() => ({}));
        add.disabled = false;
        if (r.ok) {
          toast("Added " + email + " as " + role + ".");
          await loadMeta();
          renderDialog();
        } else toast(j.error || "Could not add.", "err");
      };
      add.addEventListener("click", doAdd);
      q("#crab-invite-email").addEventListener("keydown", (e) => {
        if (e.key === "Enter") doAdd();
      });
    }

    const make = q("#crab-link-make");
    if (make)
      make.addEventListener("click", async () => {
        const role = q("#crab-link-role").value;
        make.disabled = true;
        const r = await fetch("/api/board/invite?board=" + encodeURIComponent(board), {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ role }),
        });
        const j = await r.json().catch(() => ({}));
        make.disabled = false;
        if (r.ok) {
          q("#crab-link-out").value = j.url;
          toast("Link ready. Copy it and send it over.");
        } else toast(j.error || "Could not create a link.", "err");
      });

    const copy = q("#crab-link-copy");
    if (copy)
      copy.addEventListener("click", async () => {
        const inp = q("#crab-link-out");
        if (!inp.value) return toast("Create a link first.", "err");
        try {
          await navigator.clipboard.writeText(inp.value);
          toast("Copied to clipboard.");
        } catch (e) {
          inp.select();
          toast("Press Ctrl/Cmd+C to copy.");
        }
      });
  }

  // typed-id confirmation, same rule the server enforces
  function renderDelete() {
    const title = (meta && meta.title) || board;
    overlay.innerHTML = `
      <div class="crab-dialog" role="dialog" aria-modal="true" aria-label="Delete ${esc(title)}" tabindex="-1">
        <div class="crab-dialog-head"><h3>Delete “${esc(title)}”?</h3>
          <button class="crab-icon-btn" id="crab-close" type="button" aria-label="Close" title="Close">${ICON.close}</button></div>
        <div class="crab-dialog-body">
          <p class="crab-hint">This permanently deletes the drawing, its history and everyone's access. It cannot be undone.</p>
          <div class="crab-label">Type <b class="crab-literal">${esc(board)}</b> to confirm</div>
          <input type="text" id="crab-confirm" autocomplete="off" aria-label="Board id" style="width:100%">
          <div class="crab-row" style="margin-top:14px;justify-content:flex-end">
            <button class="crab-btn" id="crab-cancel" type="button">Cancel</button>
            <button class="crab-btn danger" id="crab-confirm-go" type="button" disabled>Delete forever</button>
          </div>
        </div>
      </div>`;
    wireClose();
    const inp = overlay.querySelector("#crab-confirm");
    const go = overlay.querySelector("#crab-confirm-go");
    inp.focus();
    inp.addEventListener("input", () => {
      go.disabled = inp.value !== board;
    });
    overlay.querySelector("#crab-cancel").addEventListener("click", renderDialog);
    go.addEventListener("click", async () => {
      go.disabled = true;
      const r = await fetch("/api/board/delete?board=" + encodeURIComponent(board), {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ confirm: inp.value }),
      });
      if (r.ok) location.href = "/";
      else {
        go.disabled = false;
        toast(((await r.json().catch(() => ({}))).error) || "Could not delete.", "err");
      }
    });
  }

  function wireClose() {
    const c = overlay.querySelector("#crab-close");
    if (c) c.addEventListener("click", closeDialog);
  }

  renderTop();
  queueFit();
  loadMeta();
})();
