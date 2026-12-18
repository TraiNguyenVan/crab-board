# Crab Board rebuild: multi-agent implementation plan

This turns [rebuild-plan.md](rebuild-plan.md) (the decisions from the interview) into work for five agents: me as lead and four delegates. It covers who owns which files, the order of work, the contracts agents build against, the gates before each deploy, and how secrets are handled.

Starting point: `main` at `1475f46`, Workers + 2 Durable Objects, prebuilt Excalidraw **0.18.0** bundle, hand-written router in [index.js](file:///home/trai/Work/crab-board/src/index.js).

## User Review Required

> [!IMPORTANT]
> **PRs first, merge only on your word.** Each stage becomes a GitHub PR into `main`. I never merge a PR, and never deploy to production, until you explicitly say to merge that PR. Preview deploys come from the PR branch, so you can try it before deciding.

> [!IMPORTANT]
> **Secrets stay with the lead.** Only I (lead) read `~/crab-board/.keys` and `~/crab-board/.cfenv`, and only to run deploys at a gate. No delegate gets them, sees them in a brief or a worktree, or prints them. The preview Worker gets **its own** `BOARD_KEY`, `VIEW_KEY` and `SESSION_SECRET` (generated into `~/crab-board/.keys.preview`, mode 600), so a leaked preview key never opens production.

> [!WARNING]
> **Production deploys happen at four gates**: after stages 1, 2, 3 and 4+5. Each needs the preview checks green, the PR open, **and your explicit "merge"**. Order at a gate: you say merge → I merge the PR → I deploy production from `main` → production smoke. Nothing goes to `board.mairapvipproforsure.id.vn` before that.

> [!CAUTION]
> **Stage 3 moves board storage** from one `doc` value to SQLite rows. The room imports `doc` on first load and **keeps the old `doc` value for one release**, so a rollback is safe. Before the stage-3 production deploy I export every board to `~/crab-board/backup-<date>/` with a script that only reads.

## Open Questions

> [!IMPORTANT]
> 1. **Google Console:** once the preview URL exists (after wave 1) you'll need to add it as an authorized JavaScript origin. Fine for me to pause until then?

---

## Team

| Agent | Provider / model | Role | Why this agent |
|---|---|---|---|
| **Lead** (this thread) | Antigravity · Claude Opus 5.5 | Project skeleton, contracts, integration, reviews, deploys, secrets | Holds the whole context and the credentials |
| **Codex-A · Backend** | Codex · `gpt-6-luna` · `reasoningEffort: high` | Hono API port, room server (merge, presence, images, history, thumbnails), Worker tests | Careful, stateful server logic; needs to be exact |
| **Codex-B · Realtime client** | Codex · `gpt-6-luna` · `reasoningEffort: high` | Board page on npm Excalidraw, sync client, cursor layer, thumbnails, Playwright | Tricky client-side merge and coordinate maths |
| **Sonnet · UI and motion** | Antigravity · `claude-sonnet-5-5` · `thought_level: medium` | Design tokens, UI kit, account menu, Share dialog, boards page, sign-in page, all GSAP, stage-5 UI | Strongest at interface work and taste |
| **Flash · Ops and QA** | OpenCode · `opencode/deepseek-v4.1-flash-free` ("DeepSeek V4.1 Flash 1214 Free") · `variant: high` | Deploy/smoke/verify scripts, preview env, CI, test fixtures, README | Cheap and fast; tasks narrow and fully specified |

Every delegate runs through `delegate_task` with `isolation: "worktree"`, branched from the **local** stage branch. Delegates **don't push, don't open PRs, don't deploy, and don't touch secrets**. They commit on their own branch and report back. I review and fold their branches into the stage branch.

### Branches and PRs
| Branch | Contains | PR |
|---|---|---|
| `rebuild/stage-1` | skeleton + API port + scripts + CI (Codex-A, Flash) | → `main` |
| `rebuild/stage-2` | board on npm Excalidraw + UI kit + overlay (Codex-B, Sonnet) | → `rebuild/stage-1` until that merges, then retargeted to `main` |
| `rebuild/stage-3` | room v2 + sync client + cursors + thumbnails | stacked on stage 2 the same way |
| `rebuild/stage-4-5` | redesign, motion, extras, cleanup | stacked on stage 3 the same way |

- I push stage branches and open the PRs (description: what changed, test output, preview URL, screenshots). I link every PR in this thread.
- **I never merge.** When you say "merge stage N", I merge that PR (squash, like #1 to #4), deploy production from `main`, run the production smoke, and retarget the next PR to `main`.
- Work on later stages continues on the stacked branches while earlier PRs wait for you, so nothing blocks on review. If you ask for changes on an earlier PR, I fix it there and rebase the stack.

## How the work flows

```mermaid
flowchart TD
  L0["Lead: skeleton + contracts on rebuild/stage-1"] --> W1
  subgraph W1["Wave 1 (parallel)"]
    A1["Codex-A: Stage 1 API port + Worker tests"]
    B1["Codex-B: Stage 2 board on npm Excalidraw, old protocol"]
    S1["Sonnet: tokens, UI kit, motion lib, account menu, Share dialog"]
    F1["Flash: scripts, preview env, CI"]
  end
  W1 --> G1{"Gate 1: PR + preview green, user says merge"}
  G1 -->|deploy| P1["Prod: Stage 1 (no visible change)"]
  P1 --> W2
  subgraph W2["Wave 2"]
    B2["Codex-B: put Sonnet's components into the board; Stage 2 done"]
    A2["Codex-A: Stage 3 room v2 (SQLite, patch, presence, files, history, thumbs)"]
    S2["Sonnet: Stage 4 boards page + sign-in page"]
    F2["Flash: Playwright harness, merge test cases, mint-session script"]
  end
  B2 --> G2{"Gate 2"} -->|deploy| P2["Prod: new board page"]
  A2 --> B3["Codex-B: Stage 3 client (patch, merge, cursors, thumbs)"]
  B3 --> R3["Fresh Codex review of the merge logic"] --> G3{"Gate 3 + backup"} -->|deploy| P3["Prod: presence + per-shape merge"]
  P3 --> W3
  subgraph W3["Wave 3"]
    S3["Sonnet: finish motion + Stage 5 UI"]
    A3["Codex-A: history and activity endpoints"]
    B4["Codex-B: history preview on canvas, Ctrl K actions"]
    F3["Flash: remove old code, README, final QA"]
  end
  W3 --> G4{"Gate 4"} -->|deploy| P4["Prod: redesign + extras"]
```

### Who owns which files (prevents merge conflicts)

| Path | Owner | Notes |
|---|---|---|
| `package.json`, `wrangler.jsonc`, `vite.config.ts`, `tsconfig*.json` | **Lead** | Delegates ask for dependencies in their report; I add them |
| `shared/protocol.ts`, `shared/api.ts` | **Lead** (written before wave 1 and wave 2) | Changes go through me |
| `worker/**` (minus `worker/pages/**` from wave 2 on) | Codex-A | |
| `worker/pages/**` | Codex-A in wave 1 (copied over as is), **Sonnet from wave 2** | |
| `tests/worker/**` | Codex-A | |
| `app/board/**` | Codex-B | Excalidraw host, sync, cursors, thumbnails |
| `tests/e2e/**` | Codex-B (Flash builds the harness in wave 2) | |
| `app/ui/**`, `app/boards/**`, `app/motion/**`, `app/styles/**` | Sonnet | |
| `scripts/**`, `.github/**`, `README.md` | Flash | |

---

## Proposed Changes

### Lead · skeleton and contracts (before wave 1)

#### Target layout
```
worker/            Hono app + Durable Objects (TypeScript)
  index.ts         app + DO exports
  access.ts        accessFor / keyLevelOf (moved from index.js, same logic)
  auth.ts          moved from src/auth.js
  routes/          auth.ts, boards.ts, board.ts, scene.ts
  registry.ts      moved from src/registry.js
  room/            room.ts (v1 in wave 1), v2 in stage 3
  pages/           signin.ts, privacy.ts, noaccess.ts, shell.ts
app/               Vite + React root
  main.tsx         routes: /boards, /board/:id (served at / and /?board= for compatibility)
  board/  boards/  ui/  motion/  styles/
  public/          old Excalidraw bundle + fonts (kept until stage 2 ships)
shared/            protocol.ts, api.ts
tests/worker/      vitest (@cloudflare/vitest-pool-workers)
tests/e2e/         playwright
scripts/           deploy.sh, smoke.sh, verify-access.py, mint-session.mjs, backup-boards.mjs
```

#### [MODIFY] package.json
```json
{
  "type": "module",
  "scripts": {
    "dev": "vite",
    "build": "vite build",
    "typecheck": "tsc -b",
    "test": "vitest run --project worker",
    "e2e": "playwright test",
    "deploy:preview": "scripts/deploy.sh preview",
    "deploy:prod": "scripts/deploy.sh production"
  },
  "dependencies": {
    "hono": "^4", "zod": "^3",
    "react": "^19", "react-dom": "^19",
    "@excalidraw/excalidraw": "~0.18.0",
    "@tanstack/react-query": "^5",
    "@radix-ui/react-dialog": "*", "@radix-ui/react-dropdown-menu": "*", "@radix-ui/react-tabs": "*",
    "gsap": "^3.13", "@gsap/react": "^2"
  },
  "devDependencies": {
    "vite": "^7", "@vitejs/plugin-react": "*", "@cloudflare/vite-plugin": "*",
    "wrangler": "^4.175.0", "typescript": "^5",
    "tailwindcss": "^4", "@tailwindcss/vite": "^4",
    "vitest": "*", "@cloudflare/vitest-pool-workers": "*", "@playwright/test": "*"
  }
}
```
I'll pin exact versions when I install. Excalidraw stays on 0.18.x to match the stored drawings and today's bundle.

#### [MODIFY] wrangler.jsonc
```jsonc
{
  "name": "crab-board",
  "main": "worker/index.ts",
  "compatibility_date": "2026-12-01",
  "assets": { "not_found_handling": "single-page-application",
              "run_worker_first": ["/", "/privacy", "/j/*", "/api/*"] },
  "durable_objects": { "bindings": [
    { "name": "ROOM", "class_name": "BoardRoom" },
    { "name": "REGISTRY", "class_name": "Registry" } ] },
  "migrations": [
    { "tag": "v1", "new_sqlite_classes": ["BoardRoom"] },
    { "tag": "v2", "new_sqlite_classes": ["Registry"] } ],
  "vars": { "GOOGLE_CLIENT_ID": "871116741306-…", "MAX_BOARDS_PER_USER": "5" },
  "env": {
    "preview": {
      "name": "crab-board-preview",
      "workers_dev": true,
      "vars": { "GOOGLE_CLIENT_ID": "871116741306-…", "MAX_BOARDS_PER_USER": "5", "PREVIEW": "1" }
    }
  }
}
```
Durable Objects belong to the script they're deployed with, so `crab-board-preview` gets its own empty data automatically. Class names and migration tags don't change, so production data isn't touched.

#### [NEW] shared/protocol.ts (written before wave 2; v1 types written before wave 1)
```ts
// ---- v1 (today's protocol, kept for one release after stage 3) ----
export type V1ClientMsg = { type: "save"; elements: El[]; files?: Files; appState?: object } | { type: "ping" };
export type V1ServerMsg =
  | { type: "init"; level: Level; rev: string; elements: El[]; files: Files; appState: object }
  | { type: "scene"; rev: string; elements: El[]; files: Files }
  | { type: "saved"; rev: string } | { type: "error"; error: string }
  | { type: "deleted" } | { type: "pong" };

// ---- v2 (socket opened with /api/ws?board=…&v=2) ----
export type Peer = { id: string; name: string; color: string; picture?: string; level: Level; guest: boolean };
export type C2S =
  | { type: "patch"; elements: El[] }                 // changed shapes only (deleted ones as isDeleted: true)
  | { type: "cursor"; x: number; y: number; tool: "pointer" | "laser"; sel?: string[] } // scene coords, ≤ 20/s
  | { type: "idle" }                                  // stop showing my cursor
  | { type: "ping" };
export type S2C =
  | { type: "init"; v: 2; level: Level; seq: number; elements: El[]; fileIds: string[]; appState: object; you: Peer; peers: Peer[] }
  | { type: "patch"; seq: number; from: string; elements: El[] }   // only shapes that won the merge
  | { type: "ack"; seq: number }
  | { type: "peer-join"; peer: Peer } | { type: "peer-leave"; id: string }
  | { type: "cursor"; id: string; x: number; y: number; tool: "pointer" | "laser"; sel?: string[] }
  | { type: "idle"; id: string }
  | { type: "restored"; seq: number; snapshotId: number; by: string }
  | { type: "deleted" } | { type: "error"; error: string } | { type: "pong" };
```

---

### Wave 1 · Codex-A · Stage 1: API port to Hono (no change in behaviour)

#### [NEW] worker/index.ts, worker/access.ts, worker/routes/*.ts, worker/auth.ts, worker/registry.ts, worker/room/room.ts
- Move `src/*.js` to TypeScript **with the same logic**: identical paths, status codes, JSON fields and error messages (`"only the owner can rename"`, `"type the board id to confirm"`, …). Pages move to `worker/pages/*.ts` exactly as they are.
- `zod` schemas, with a custom error hook that returns the **same message strings** the current code does.
- Hono layout:
```ts
const app = new Hono<{ Bindings: Env; Variables: { acc: Access } }>();
app.route("/api/auth", authRoutes);       // google, logout
app.get("/api/me", me);
app.post("/api/boards", createBoard);
app.use("/api/board/*", withAccess);       // sets c.var.acc = await accessFor(...)
app.route("/api/board", boardRoutes);      // meta, member, invite, rename, delete
app.all("/api/(scene|save|ws)", withAccess, forwardToRoom);
app.get("/privacy", privacy); app.get("/j/:token", join); app.get("/", rootPage);
```

#### [NEW] tests/worker/*.test.ts
One test per row of the README access table, plus: delete needs a signed-in owner (a `?k=` key never deletes), a viewer socket `save` gets `error read-only`, rename with an empty title returns 400, the board cap returns 429, an expired invite returns 410. Sessions are minted in-test with a test `SESSION_SECRET`.

**Done when:** `npm run typecheck && npm test` pass; the old `app.js` board still works under `npm run dev`.

---

### Wave 1 · Codex-B · Stage 2: board page on npm Excalidraw (old protocol)

#### [NEW] app/board/BoardPage.tsx, app/board/useBoardSocket.ts, app/board/legacySync.ts
- `<Excalidraw>` from `@excalidraw/excalidraw` 0.18, `viewModeEnabled` when the access level is `view`, theme handled by Excalidraw.
- `legacySync.ts` speaks **v1** exactly as today's `app-ws.jsx`: whole-drawing `save` debounced at 600 ms, applies `scene` messages, `deleted` closes with code 4404. It reconnects with backoff 0.5, 1, 2, 4 … up to 10 s.
- Exposes a connection-state hook (`connecting | live | saving | saved | offline | readonly | error`) so nothing reads the text of `#hud` any more.
- UI slots: `renderTopRightUI={() => <TopRight />}`, which is a placeholder until Sonnet's components land, and `<MainMenu>` items.
- Boot config: the Worker's `shell.ts` still injects `window.__CFG` (same fields as today) so the access logic doesn't change.

**Done when:** an existing board opens under `npm run dev` (with `wrangler dev` holding real-looking data); two tabs on the same key link see each other's edits; a viewer can't edit.

---

### Wave 1 · Sonnet · UI kit and motion library

#### [NEW] app/styles/tokens.css (look A)
```css
@theme {
  --color-ink: #1b1b1f; --color-muted: #5c5c5c; --color-line: #ebebeb;
  --color-primary: #6965db; --color-primary-hover: #5753d0; --color-primary-active: #4440bf;
  --color-surface-low: #ececf4; --color-surface-high: #f1f0ff; --color-primary-light: #e3e2fe;
  --color-ok: #2f9e44; --color-warn: #e8590c; --color-bad: #e03131;
  --font-sans: Assistant, system-ui, sans-serif;
  --radius-md: .5rem; --radius-lg: .75rem;
}
.dark { /* values from crab-ui.css .crab-dark */ }
```

#### [NEW] app/ui/*
`Button`, `IconButton`, `Avatar` (initials under the photo, colour hashed from the email, same palette as today), `AvatarStack`, `RolePill`, `Dialog` and `Sheet` (Radix), `Menu` (Radix dropdown with arrow keys), `Toast` (stack, `aria-live`, optional Undo action), `Tabs`, `Input`, `Select`. Plus a `/dev/ui` gallery route that only exists in development.

#### [NEW] app/motion/
```ts
// motion/core.ts
gsap.registerPlugin(useGSAP, Flip);
export const DUR = { xs: .15, sm: .22, md: .3, lg: .35 };
export const EASE = { out: "expo.out", inOut: "power2.inOut", pop: "back.out(1.6)" }; // pop: avatar join only
export const mm = gsap.matchMedia();
export const REDUCED = "(prefers-reduced-motion: reduce)";
// motion/hooks.ts
useFlipList(containerRef, deps)   // Flip.getState before a change → Flip.from after; under REDUCED: fade ≤150 ms only
usePresenceStack(ref, peers)      // pop in/out
useMorphLabel(ref, state)         // "Saving…" → check → "Saved · 2s ago"
```
All components use `useGSAP({ scope })` so the animations clean up when the component unmounts. Animation touches only transform, opacity and filter, never layout properties, and **never runs on the canvas**.

#### [NEW] app/board/overlay/AccountMenu.tsx, ShareDialog.tsx (built in Sonnet's tree under `app/ui/board/`, plugged in by Codex-B in wave 2)
- Same features as today's [crab-ui.js](file:///home/trai/Work/crab-board/public/crab-ui.js), rebuilt with TanStack Query: a change shows on screen immediately and rolls back on error, and member rows update in place (Flip).
- Copy link in one click with a morphing "Copied"; Undo toast after removing a member (re-adds them with the same role); the delete confirmation keeps the rule of typing the board id; `confirm()` and `alert()` gone.

**Done when:** the gallery shows every component in each state (hover, focus, disabled, loading, error, empty), and the reduced-motion path is checked with the media query emulated.

---

### Wave 1 · Flash · Ops scripts and preview environment

#### [NEW] scripts/deploy.sh (replaces the root `deploy.sh`)
```bash
#!/usr/bin/env bash
# usage: scripts/deploy.sh preview|production
set -euo pipefail
TARGET="${1:?preview|production}"
SECRETS_DIR="${CRAB_SECRETS_DIR:-$HOME/crab-board}"
. "$SECRETS_DIR/.cfenv"                                   # exports CLOUDFLARE_API_TOKEN / ACCOUNT_ID
KEYS="$SECRETS_DIR/.keys"; ENVFLAG=""
if [ "$TARGET" = preview ]; then KEYS="$SECRETS_DIR/.keys.preview"; ENVFLAG="--env preview"; fi
[ -f "$KEYS" ] || { umask 077; python3 - > "$KEYS" <<'PY'
import secrets
print(f"BOARD_KEY={secrets.token_urlsafe(24)}\nVIEW_KEY={secrets.token_urlsafe(16)}\nSESSION_SECRET={secrets.token_urlsafe(32)}")
PY
}
set -a; . "$KEYS"; set +a
npm run build
npx wrangler deploy $ENVFLAG
for k in BOARD_KEY VIEW_KEY SESSION_SECRET; do printf '%s' "${!k}" | npx wrangler secret put "$k" $ENVFLAG >/dev/null; done
echo "deployed $TARGET"                                   # never echo key values
```

#### [MODIFY] scripts/smoke.sh, scripts/verify-access.py
- Both take `BASE` from an environment variable (production by default) and read keys from `$CRAB_SECRETS_DIR` instead of the hard-coded `/opt/data/projects/crab-board/.keys`.
- `smoke.sh` stops expecting `crab-ui.js` from stage 2 on (it checks for the new asset manifest instead).

#### [NEW] .github/workflows/ci.yml
`npm ci && npm run typecheck && npm test && npm run build` on every push and PR. **No deploy step and no secrets.**

---

### Wave 2 · Codex-A · Stage 3: room v2

#### [MODIFY] worker/room/room.ts → room/{room.ts, store.ts, merge.ts, presence.ts, history.ts, files.ts}
SQLite schema (`ctx.storage.sql`):
```sql
CREATE TABLE IF NOT EXISTS el   (id TEXT PRIMARY KEY, version INT, nonce INT, deleted INT, at INT, json TEXT);
CREATE TABLE IF NOT EXISTS file (id TEXT PRIMARY KEY, mime TEXT, created INT, data BLOB);   -- ≤ 2 MB each
CREATE TABLE IF NOT EXISTS snap (id INTEGER PRIMARY KEY, at INT, by TEXT, count INT, gz BLOB);
CREATE TABLE IF NOT EXISTS kv   (k TEXT PRIMARY KEY, v TEXT);   -- seq, appState, thumb, lastSnapAt, migrated
```
- **Import:** on first load, if KV `doc` exists and `kv.migrated` is missing, copy its elements and files into the tables and set `migrated=1`. **Don't delete `doc`** until the following release.
- **Merge** (`merge.ts`, pure and unit tested): an incoming shape wins if `version > stored.version`, or if `version == stored.version && versionNonce < stored.nonce`. That's the same tie-break as Excalidraw's `reconcileElements`. Only winners are written and broadcast, with `seq += 1`.
- **Presence:** each socket's attachment is `{ level, who, peer }`; the colour is hashed from the email, or random for guests. `peer-join` and `peer-leave` are sent on connect and close. `cursor` is fanned out to the other sockets and never stored; each socket is limited to 25 per second on the server.
- **v1 compatibility:** a v1 `save` is treated as a patch of every shape it contains (the merge discards stale ones), and v1 sockets get a whole-drawing `scene` built from the tables after each change.
- **History:** after each change, set an alarm for 30 s from now. When the alarm fires, snapshot if anything changed; on any change, snapshot straight away if `now - lastSnapAt > 5 min`. Snapshots are gzipped (`CompressionStream`) and the 50 newest are kept.
- **Restore** (stage 5 endpoint, built now): snapshot the current state first, then for every shape in the snapshot write `version = current + 1` with a fresh nonce; shapes absent from the snapshot become `isDeleted`. Broadcast `restored` plus a `patch`.
- **Files:** `PUT /api/file?board&id` (edit access; body `{mimeType, dataURL, created}`; ≤ 2 MB, otherwise 413) and `GET /api/file?board&id` (`cache-control: private, max-age=31536000, immutable`).
- **Thumbnails:** `PUT /api/board/thumb` (edit access; SVG ≤ 80 KB). It's **rejected** if it contains `<script`, `on…=` attributes, `javascript:` or `<foreignObject`. `GET` serves it with `content-type: image/svg+xml` and `content-security-policy: default-src 'none'; style-src 'unsafe-inline'; img-src data:`, and the UI shows it only through `<img>`, so scripts never run.
- **Activity:** after a change the room calls Registry `/touch {board, by, at}` at most once a minute, and `/boards` returns `lastEditedBy` and `lastEditedAt`.
- **Live counts:** `GET /api/boards/live`. The Worker asks each of the user's rooms for `/internal/peers` in parallel, with a 500 ms timeout per room.
- **Tombstones:** shapes with `deleted=1` that are older than 7 days are removed during the history alarm.

**Tests:** merge tie-breaks; a stale v1 save can't overwrite a newer v2 patch; viewers' patches are refused; the import from `doc` is idempotent; snapshot timing (with a fake clock); restore round-trips; the thumbnail sanitizer rejects each bad pattern; the file size limit.

---

### Wave 2 then 3 · Codex-B · Stage 3 client

#### [NEW] app/board/sync.ts (replaces legacySync.ts once the server is on v2)
- `onChange`: compare against the last sent `version` for each id, so only changed shapes go out; patches are batched every 120 ms.
- Incoming `patch`: `reconcileElements(local, remote, appState)` then `updateScene({ elements, captureUpdate: CaptureUpdateAction.NEVER })`, so remote edits don't land in the local undo history.
- Files: upload any file id not yet known to the server, and fetch file ids referenced by incoming shapes, then `addFiles`.
- Thumbnail: after 8 s idle with changes, and at most once a minute, `exportToSvg({ elements, appState: { exportBackground: true }, files, skipInliningFonts: true })`, shrunk to fit 320×200, then `PUT`.

#### [NEW] app/board/cursors/CursorLayer.tsx
- An absolutely positioned layer that ignores pointer events. Screen position = `(sceneX + scrollX) * zoom + offsetLeft` (same for y), recomputed whenever Excalidraw's `onScrollChange` fires.
- One element per peer, moved with `gsap.quickTo(el, "x"/"y", { duration: .12, ease: "power3.out" })`. The name tag fades after 3 s idle. The laser tool leaves a short trail on an `<svg>` polyline.
- With reduced motion, cursors jump to each new position with no glide.
- Outgoing cursor: `onPointerUpdate`, at most 20 per second, paused while `document.hidden`.

#### [NEW] tests/e2e/presence.spec.ts
Two browser contexts on the preview, using the edit key link: A draws a rectangle, and B must see it within 2 s **and** see A's cursor label. Then both edit **different** shapes in the same 200 ms window, and both survive.

---

### Wave 2 · Sonnet · Stage 4: boards page and sign-in page

#### [NEW] app/boards/BoardsPage.tsx and parts
- Header with search (`/` focuses it), avatar menu and "New board" (`N`).
- `Tabs`: All · Owned · Shared with me. A card grid with the thumbnail `<img>` (an initials placeholder until one exists), a "N here" badge from `/api/boards/live` (polled every 20 s while the tab is visible), "Edited 2 min ago by Minh", a member `AvatarStack` and a `RolePill`.
- Create dialog: title → board id filled in automatically (`My Plan` → `my-plan`), checked live against the board id rule. The board-cap message is shown before the user submits.
- Rename, delete and leave update the page in place; leave gets an Undo toast. Delete keeps the typed confirmation because the server requires it.
- Motion: Flip on filter, search, create and delete; cards fade up in sequence on first load (`stagger: .03`, only once per session).

#### [MODIFY] worker/pages/signin.ts, privacy.ts, noaccess.ts
Server-rendered HTML in look A. The sign-in page loads `gsap` from the built assets (no React): two demo cursors draw a small sketch in a loop (a GSAP timeline on SVG paths with `drawSVG`-style stroke-dashoffset). It **pauses** with reduced motion or while the tab is hidden. Copy stays factual (no new claims without your OK).

#### Motion spec (all GSAP)
| Moment | Animation | Duration / ease | Reduced motion |
|---|---|---|---|
| Boards grid change | `Flip.from(state, {absolute: true, scale: true})` | .35 · expo.out | opacity cross-fade .15 |
| Card hover | thumbnail `scale: 1.04`, lift −2 px | .25 · expo.out | none |
| Avatar joins | scale .4 → 1 | .45 · back.out(1.6) | opacity .15 |
| Avatar leaves | scale → .6, opacity 0 | .2 · power2.in | opacity .15 |
| Toast | y 14 → 0, opacity | .3 · expo.out | opacity .15 |
| Share dialog | from the Share button's position: scale .96 → 1, opacity | .22 · expo.out | opacity .15 |
| Member row add/remove | Flip | .3 · expo.out | opacity .15 |
| Save indicator | text cross-fade + check-mark stroke draw | .22 · expo.out | text swap |
| Remote cursor | `quickTo` x/y | .12 · power3.out | jumps |
| Ctrl K palette | scale .98 → 1, blur 6 px → 0 | .2 · expo.out | opacity .15 |
| History scrub | canvas preview cross-fade | .18 · power2.inOut | instant |

---

### Wave 2 · Flash · Test tooling

#### [NEW] playwright.config.ts, tests/e2e/fixtures.ts
`BASE_URL` comes from the environment (preview); keys come from `$CRAB_SECRETS_DIR/.keys.preview`, read when the test runs and never written to logs or the repo.

#### [NEW] scripts/mint-session.mjs
Mints a session cookie for a test email using the **preview** `SESSION_SECRET`, and refuses to run if `BASE` isn't the preview host. It's used by e2e tests that need a signed-in owner, editor or viewer.

#### [NEW] scripts/backup-boards.mjs
Read-only export of every board's `/api/scene` and the registry list to `~/crab-board/backup-<date>/`. It needs an owner session, minted by the lead.

#### [NEW] tests/worker/fixtures/merge-cases.json
Spelled-out cases for Codex-A's merge tests: a tie with a different nonce, a delete racing an edit, a bound arrow plus its container, a group moved by two people, text inside a container.

---

### Wave 3 · Stage 5 extras

| Item | Sonnet (UI) | Codex-A (server) | Codex-B (canvas) |
|---|---|---|---|
| Version history | Side panel: timeline of snapshots (time, who, shape count), scrub, Restore button with Undo toast | `GET /api/board/history`, `GET /api/board/history/:id`, `POST /api/board/restore` | Preview a snapshot read-only on the canvas, with a cross-fade |
| Activity | "Edited 2 min ago by Minh" on cards | `/touch` (already in stage 3) | – |
| Ctrl K palette | Palette UI, fuzzy search, Flip on results | – | Actions: invite, copy viewer link, go to board, open history |
| Dark mode | `.dark` tokens; follows the system on the boards page and Excalidraw's theme in the board | – | Sends Excalidraw's theme to the shell |
| Mobile | Boards page layout and Share as a bottom sheet below 730 px; touch targets ≥ 44 px | – | Cursor layer handles pinch zoom |

#### Flash · wave 3
Delete `src/`, `public/app.js`, `public/crab-ui.*`, the root `deploy.sh` and `smoke.sh` (moved to `scripts/`), plus `ws-probe.mjs`/`ws-public.mjs` if they're not used. Rewrite the README (layout, API, the protocol v2 table, deploy). Run the final QA checklist.

---

## Briefs to the delegates (what each `delegate_task` gets)

Every brief includes: the worktree base (the current stage branch at a given commit), the files it owns, the contracts (`shared/*.ts`), the commands that define "done", "**don't push, don't open or merge PRs, don't deploy, never read ~/crab-board, don't edit files outside your ownership; ask in your report for dependencies or contract changes**", and a final report format (branch, head SHA, what changed, test output, open issues).

- **Sonnet's brief** also says to read the impeccable and GSAP skills if it can open them. If it can't, the brief already contains the key rules: look A tokens, the motion table, reduced motion via `gsap.matchMedia`, `useGSAP` scoping, animate only transform/opacity, no emoji used as icons, no side-stripe borders, keyboard focus everywhere.
- **Flash's tasks** are written as checklists with exact file contents where possible, because it's the lightest model. Anything it gets wrong is caught by CI and my review.

## Review and integration
1. I review every delegate branch in full, fold it into the stage branch, and run `typecheck`, `test` and `build`. Small fixes I make myself. Then I push the stage branch and update its PR.
2. **One extra review:** after Codex-B's stage-3 client, a **fresh** Codex `gpt-6-luna` `high` reviews the merge logic and protocol use on server and client together. That's a new `delegate_task` with the diff, the contracts and the e2e results.
3. Conflicts or contract changes go back to the owning agent as a new task with my findings.

## Verification Plan

### Automated tests (run by the lead at every gate)
```bash
npm ci
npm run typecheck
npm test                                   # Worker + room unit tests (vitest-pool-workers)
npm run build
CRAB_SECRETS_DIR=~/crab-board npm run deploy:preview
BASE=https://crab-board-preview.<sub>.workers.dev CRAB_SECRETS_DIR=~/crab-board scripts/smoke.sh
BASE=https://crab-board-preview.<sub>.workers.dev CRAB_SECRETS_DIR=~/crab-board python3 scripts/verify-access.py
BASE_URL=https://crab-board-preview.<sub>.workers.dev npm run e2e        # from stage 3 on
.agent/skills/impeccable/scripts/impeccable detect --json --changed     # stages 2, 4, 5
```

### Gate checklist
| Gate | Must be true before production |
|---|---|
| every gate | PR open with green CI, preview link and test output; **your explicit "merge"** |
| 1 | All of the above green; production smoke matches today's output line for line after the deploy |
| 2 | Existing production boards open and look the same on preview copies; viewer can't edit; deleted board shows "gone" |
| 3 | Backup taken; e2e presence and concurrent-edit tests pass; an old tab (v1) and a new tab (v2) stay in sync on preview; the fresh Codex review has no blocking findings |
| 4 | Detector clean; keyboard-only run-through; reduced motion checked; mobile at 390 px; dark mode screenshots |

### Manual checks for you (on preview, each gate)
- Sign in with Google, create a board, invite a second account as editor, and draw from both. You should see each other's cursors and avatars.
- Leave a member out of the list, rename, delete (typing the id), leave plus Undo.
- Stage 5: restore an older version, then Undo it; Ctrl K → "Copy viewer link".

### Rollback
`npx wrangler rollback` (production) to the previous version. Room data stays compatible because `doc` is kept through stage 3 plus one release, and the old Registry format is never changed.

## Risks
| Risk | Mitigation |
|---|---|
| Two agents edit the same file | Ownership table; only the lead edits shared config |
| The free DeepSeek model gets stuck or produces weak code | Narrow, checklist-style tasks; CI plus lead review; the lead takes over any task that fails twice |
| Merge edge cases (bindings, groups) | Fixture cases, the fresh review, the e2e concurrent-edit test |
| Cursor misalignment when zoomed or pinched | Coordinate maths in one tested function; manual check on mobile |
| Free-tier request limits from cursor traffic | 20/s from each client, 25/s cap per socket on the server, paused in hidden tabs |
| 2 MB value limit | Files are stored per row with a 413 above 2 MB; snapshots gzipped; shapes stored per row |
| Secrets leak | Only the lead deploys; separate preview secrets; scripts never echo values; `.keys*` git-ignored |
