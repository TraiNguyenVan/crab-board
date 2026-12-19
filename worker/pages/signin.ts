import { brand, esc, head } from "./shared";

/**
 * Signed-out page (also the Google OAuth homepage): sign-in plus a small looping
 * sketch. The sketch is drawn by /assets/signin.js (GSAP, no React), a stable
 * file name emitted by the Vite build (see vite.config.ts); it pauses with
 * reduced motion and while the tab is hidden.
 */
export interface LandingPageArgs {
  /** Kept for callers that pass `user: null`; the signed-in boards page is the SPA. */
  user?: null;
  clientId: string;
  error?: string | null;
  next?: string;
}

export const SIGNIN_SCRIPT_SRC = "/assets/signin.js";

const SIGNIN_CSS = `
main.hero{max-width:1040px;display:grid;grid-template-columns:minmax(0,26rem) minmax(0,1fr);gap:48px;align-items:center;padding-top:56px}
.hero h1{font-size:34px}
.hero .copy .card{margin-top:4px}
.demo{position:relative;border-radius:14px;border:1px solid var(--line);background:var(--island);box-shadow:var(--shadow);overflow:hidden;aspect-ratio:400/260}
.demo svg{display:block;width:100%;height:100%}
.demo .dots{fill:var(--line)}
.demo .stroke{stroke-dasharray:1;fill:none;stroke-width:3;stroke-linecap:round;stroke-linejoin:round}
.demo .tag{font:700 11px var(--font)}
.demo-cap{margin:10px 2px 0;font-size:13px;color:var(--muted)}
.gsi-wrap{min-height:44px}
@media(max-width:860px){main.hero{grid-template-columns:minmax(0,1fr);gap:28px;padding-top:28px}.hero h1{font-size:26px}}
`;

const GSI_SCRIPT = (clientId: string, next: string) => `<script src="https://accounts.google.com/gsi/client" async defer></script>
<script>
window.addEventListener("load", () => {
  const boot = () => {
    if (!window.google || !google.accounts) return setTimeout(boot, 120);
    google.accounts.id.initialize({
      client_id: ${JSON.stringify(clientId)},
      callback: async (res) => {
        const r = await fetch("/api/auth/google", {
          method: "POST", headers: { "content-type": "application/json" },
          body: JSON.stringify({ credential: res.credential, next: ${JSON.stringify(next)} }),
        });
        if (r.ok) { const j = await r.json(); location.href = j.next || "/"; }
        else {
          const j = await r.json().catch(() => ({}));
          const box = document.getElementById("signin-err");
          box.textContent = "Sign-in failed: " + (j.error || r.status);
          box.hidden = false;
        }
      },
    });
    google.accounts.id.renderButton(document.getElementById("gsi"), {
      theme: "outline", size: "large", text: "signin_with", shape: "pill", logo_alignment: "left",
    });
  };
  boot();
});
</script>`;

export function landingPage({ clientId, error, next }: LandingPageArgs): string {
  const gsi = clientId
    ? GSI_SCRIPT(clientId, next || "/")
    : `<script>document.getElementById("gsi").innerHTML = '<span class="err">Google sign-in is not configured yet (missing client id).</span>';</script>`;

  return `${head("Crab Board", SIGNIN_CSS)}<body>
<header>${brand}<div id="who"></div></header>
<main class="hero">
<div class="copy">
<h1>Sign in to open a board</h1>
<p class="lede">Boards are shared with a Google account: whoever you invite sees exactly what you allow — view only, or edit.</p>
${error ? `<div class="err" role="alert">${esc(error)}</div>` : ""}
<div id="signin-err" class="err" role="alert" hidden></div>
<div class="card"><div class="row"><div id="gsi" class="gsi-wrap"></div>
<span class="note">Sign in with the Google account you want on the board.</span></div></div>
</div>
<div>
<div class="demo" aria-hidden="true"><svg data-demo viewBox="0 0 400 260" preserveAspectRatio="xMidYMid slice">
<defs><pattern id="dots" width="16" height="16" patternUnits="userSpaceOnUse"><circle class="dots" cx="2" cy="2" r="1"/></pattern></defs>
<rect width="400" height="260" fill="url(#dots)"/><g data-strokes></g><g data-cursors></g></svg></div>
<p class="demo-cap">Two people drawing on the same board.</p>
</div>
</main>
<footer><a href="/privacy">Privacy</a></footer>
${gsi}
<script type="module" src="${SIGNIN_SCRIPT_SRC}"></script>
</body></html>`;
}
