# Crab Board

A small shared [Excalidraw](https://excalidraw.com) board server that runs on Cloudflare Workers.
Several people can draw on the same board at once. Access is controlled per board: a Google
sign-in decides who is an owner, an editor or a viewer, and the older keyed links still work for
people who just need a link.

    https://board.mairapvipproforsure.id.vn          # production
    https://board.mairapvipproforsure.id.vn/?board=dsa
    https://board.mairapvipproforsure.id.vn/privacy
    https://crab-board-preview.traipupgmobile.workers.dev   # preview Worker (separate data)

## Using the board

On the dashboard, press `/` to search and `N` to create a board. Filter by ownership
or open a card menu to rename, delete or leave. You can undo leaving for seven seconds.
Hovering or focusing the Undo action pauses that timer.

On a board, press `Ctrl+K` or `Cmd+K` for commands. Use version history to preview
a snapshot without changing the live drawing. Press Escape to return to the board.
Editors can restore a version for everyone. The Undo action restores the snapshot
taken immediately before that change.

## How access works

Access is resolved per request in `worker/access.ts`. A board id is the `board` query parameter
and must match `[a-z0-9][a-z0-9_-]{0,31}`; when omitted on the root page the default board name is
`board`.

| Access | How it is granted | Can read | Can write | Can share |
| --- | --- | --- | --- | --- |
| `?k=<BOARD_KEY>` | secret edit key in the URL | yes | yes | no |
| `?k=<VIEW_KEY>` | secret view key in the URL | yes | no | no |
| owner | Google account that created the board | yes | yes | yes (and changes roles) |
| editor | invited by the owner | yes | yes | yes (viewer links only) |
| viewer | invited by the owner | yes | no | no |

- The key is also stored as a `board_key` cookie (`HttpOnly; Secure; SameSite=Lax; Path=/`) after
  the first visit, so a keyed link works without keeping `?k=` in the address bar.
- Owner, editor and viewer roles live in the `Registry` Durable Object (`worker/registry.ts`):
  one record per board holding the owner, a map of `email -> role`, and invite tokens. The
  `BoardRoom` Durable Object (`worker/room/room.ts`) only ever sees the access level the Worker
  computed and refuses writes from a `view` socket or HTTP request, so a viewer cannot write even
  with a modified page.
- Invite links (`/j/<token>`) are valid for 14 days. The owner can mint invite links for editors
  or viewers; an editor can mint viewer links only.
- Deleting a board requires a signed-in owner and typing the board id into
  `{ "confirm": "<board id>" }`. A `?k=` key link never grants delete. The room is wiped first
  (open sockets receive `deleted` and close with code `4404`), then the Registry record and its
  invite tokens are removed.
- Limits: a signed-in user can own at most `MAX_BOARDS_PER_USER` boards (default 5), and a board
  has at most 50 members. The cap returns `429` with `{ "error": "...", "limit": ... }`.

## Google sign-in and security

`POST /api/auth/google` receives the Google ID token (`credential`) from Google Identity
Services. `worker/auth.ts` verifies it against Google's JWKS (RS256 signature, issuer, audience
equal to `GOOGLE_CLIENT_ID`, expiry, and `email_verified !== false`) and then mints the app's own
HMAC-SHA256-signed `crab_session` cookie (30 days, `HttpOnly; Secure; SameSite=Lax; Path=/`). No
Google client secret is stored: the ID token is the whole proof, and the audience check pins it
to this app's client id. `GOOGLE_CLIENT_ID` is public in `wrangler.jsonc`; add the production and
preview origins to the Google OAuth client's Authorized JavaScript origins.

`SESSION_SECRET`, `BOARD_KEY` and `VIEW_KEY` are Worker secrets, never committed. Rotating
`SESSION_SECRET` signs everybody out; rotating the board keys invalidates existing key links and
`board_key` cookies. Treat a keyed URL as a secret because URLs can leak through history,
referrers and logs — `BOARD_KEY` is an edit credential and `VIEW_KEY` is read-only. The scripts
here do not print key values or secrets.

Other safeguards:

- A viewer's `POST /api/save` returns `403 { "error": "read-only" }`; viewer WebSocket saves get
  an `error` message. File, thumbnail and restore writes are also refused for `view` access.
- Incoming patches (v1 `/api/save` and `save`, v2 `patch`) are validated before merging. Each
  element must have a non-empty id of at most 256 UTF-8 bytes, safe integer `version` and
  `versionNonce` in `0..2147483647`, and optional boolean `isDeleted`. v2 patches accept at most
  2000 elements, each serialized element at most 128 KiB UTF-8 and the serialized elements array
  at most 2 MiB UTF-8. v1 whole-scene saves use separate, larger limits so legacy boards keep working:
  at most 20000 elements, each at most 512 KiB and the summed elements at most 6 MiB; `files` at
  most 500 entries and 8 MiB serialized, and `appState` at most 256 KiB serialized. A v1 save
  with no `elements` field defaults it to `[]`, so files/appState-only saves still apply.
- A v1 save may resend an individually invalid legacy element only when its full JSON value matches
  the stored payload; that record is omitted from the merge so unrelated valid edits can proceed.
  New or changed invalid elements remain rejected. The room looks up only invalid element IDs from
  the bounded save, using chunks of at most 100; element-count, aggregate-byte and raw request/frame
  limits still apply to the complete save.
- Raw size guards run before parsing: v1 `/api/save` bodies and v1 WebSocket frames are capped
  at 16 MiB (`413 { "error": "save too large" }` over HTTP; `invalid-patch` over WebSocket), and
  v2 WebSocket frames at 4 MiB. An oversized frame only gets an `invalid-patch` reply when it is
  a v1 `save` or v2 `patch`; oversized `cursor`, `ping` or unknown frames are ignored, never
  mislabelled as a rejected patch.
- Invalid patches are rejected whole without changing the scene: HTTP returns
  `400 { "error": "invalid-patch" }` (malformed JSON body is `400 { "error": "bad json" }`), and
  WebSockets send `{ "type": "error", "error": "invalid-patch" }`. Individual element violations
  add an optional bounded `invalidIds: string[]` (up to 20 ids); v2 aggregate violations (element
  count or total bytes) add optional `"split": true` so the client can retry with smaller
  batches. Error, `saved` and `ack` replies all go through the room's exclusive queue, so they
  follow the order frames were received even when a valid frame is still saving.
  Legacy stored scenes with missing version metadata remain readable and importable (`0` defaults).
- Uploaded files are JSON bodies capped at 2 MB (`PUT /api/file`), and thumbnails are SVGs capped
  at 80 KB (`PUT /api/board/thumb`). The thumbnail sanitizer rejects `<script`, `on*=`
  attributes, `javascript:` URLs and `<foreignObject`, and `GET` serves thumbnails with
  `Content-Security-Policy: default-src 'none'; style-src 'unsafe-inline'; img-src data:` for use
  through `<img>` only.
- Only preview/test credentials are used by automated tests. Do not put real secrets in tests,
  source, logs or the repository. `.keys`, `.keys.preview`, `.cfenv`, `.dev.vars` and
  `node_modules/` are git-ignored.

## Layout

    worker/                  Cloudflare Worker + Durable Objects (TypeScript, Hono)
      index.ts               Hono app and DO exports
      access.ts              access resolution (session role + key level)
      auth.ts                Google ID-token verification and session cookies
      http.ts, validation.ts response helpers and Zod validation
      registry.ts            Registry DO: users, boards, members, invites, activity
      registry-client.ts     calls from the Worker to the global Registry DO
      room/                  BoardRoom DO: room, SQLite store, merge, presence, history, files
      routes/                auth, boards, board, scene, pages routes
      pages/                 server-rendered landing/sign-in, privacy, no-access and SPA shell
    app/                     Vite + React 19 client
      main.tsx               routes /dev/ui in development and renders the board from __CFG
      board/                 Excalidraw host, v2 sync client, v1 fallback, cursors, thumbnails
      ui/                    UI kit and board controls (account menu, share dialog, toasts, ...)
      motion/                GSAP hooks and reduced-motion helpers
      styles/                design tokens and base styles
    shared/
      protocol.ts            v1/v2 WebSocket message types and the merge tie-break helper
      api.ts                 HTTP API and boot-config TypeScript shapes
    public/                  Assistant woff2 fonts used by the UI (nothing else)
    scripts/                 deploy, smoke, access verification, backup, preview session minting
    tests/worker/            Vitest + Cloudflare Workers pool tests
    tests/e2e/               Playwright local and preview tests
    docs/                    implementation plan and design reference
    index.html               client entry; contains the <!--crab:cfg--> boot marker
    import-scenes.py, prune-elements.py, set-text.py
                             legacy v1 scene-maintenance helpers, not used by deploy or tests

Excalidraw itself is a normal npm dependency (`@excalidraw/excalidraw` ~0.18). Vite builds the
client and Worker; `vite.config.ts` copies Excalidraw's runtime fonts/data from `node_modules` to
`/excalidraw-assets/` and serves them from this origin (no esm.sh fallback). The old prebuilt
`public/app.js`, `public/app.css`, `public/crab-ui.js` and `public/crab-ui.css` bundle/overlay
have been removed; the four Assistant font files remain in `public/` for the new UI.

## Setup and local development

Requirements: Node.js 24 (as used by CI), npm, Python 3 (for the shell helper scripts), bash and
curl (for smoke/access checks).

    npm ci
    npm run dev                     # Vite dev server with local Worker bindings
    npm run typecheck               # wrangler types + tsc for app, worker and node configs
    npm test                        # Vitest Worker/DO/unit tests (fixed test secrets)
    npm run build                   # production build: Worker + client assets
    npm run build:preview           # same build with CLOUDFLARE_ENV=preview

For local board/key testing, provide local-only `BOARD_KEY`, `VIEW_KEY` and `SESSION_SECRET`
values (for example in `.dev.vars`, which is git-ignored, or through the environment with
`CLOUDFLARE_INCLUDE_PROCESS_ENV=true`, as `playwright.config.ts` does with dummy test values).
Then open the local Vite URL with `/?board=test&k=<BOARD_KEY>`. Google sign-in also needs the
local origin authorized in the Google OAuth client and a `SESSION_SECRET`.

## Preview and production deployment

Secrets live outside the repository in `$CRAB_SECRETS_DIR` (default `~/crab-board`):

    .cfenv          exports CLOUDFLARE_API_TOKEN and CLOUDFLARE_ACCOUNT_ID
    .keys           production BOARD_KEY, VIEW_KEY, SESSION_SECRET
    .keys.preview   preview BOARD_KEY, VIEW_KEY, SESSION_SECRET

    npm run deploy:preview          # scripts/deploy.sh preview -> crab-board-preview
    npm run deploy:prod             # scripts/deploy.sh production -> crab-board

`scripts/deploy.sh` checks `.cfenv` and the required keys, builds through Vite for the chosen
environment, deploys with Wrangler, and uploads `BOARD_KEY`, `VIEW_KEY` and `SESSION_SECRET` as
Worker secrets for the matching script. Production keys are never generated: missing
`$CRAB_SECRETS_DIR/.keys` is an error. Preview keys are generated into `.keys.preview` on the
first preview deploy if missing (owner-only permissions). The script never echoes key values.

Preview and production are separate Workers (`crab-board-preview` and `crab-board`). Durable
Objects belong to the deployed script, so the preview Worker has its own empty data and its own
secrets; a leaked preview key never opens production. `wrangler.jsonc` holds
`GOOGLE_CLIENT_ID`, `MAX_BOARDS_PER_USER` and the preview environment (`PREVIEW=1`); Durable
Object class names and migration tags (`v1`, `v2`) must not change.

The production hostname is attached as a zone route (`POST /zones/<zone>/workers/routes` with
pattern `board.mairapvipproforsure.id.vn/*`), not as a Worker custom domain: the custom-domain
API endpoint rejects API-token auth with `10405`.

After deploying, verify the target (see Testing below). Both check scripts accept only the
production host, `crab-board-preview.traipupgmobile.workers.dev`, or localhost over HTTPS (plain
HTTP is allowed only for localhost/127.0.0.1), and read keys from `.keys` for production or
`.keys.preview` for preview/localhost.

## API

Unless noted, `/api/board/*`, `/api/scene`, `/api/save`, `/api/ws`, `/api/file`,
`/api/board/thumb`, `/api/board/history*` and `/api/board/restore` require board access through
a `crab_session` (or `board_key` cookie) or `?k=<BOARD_KEY|VIEW_KEY>`. Missing access returns
`401`/`403` JSON (`{ "error": "denied" }` / `{ "error": "no access" }`), or the sign-in/landing
HTML on the root page. All JSON errors have the shape `{ "error": "..." }`.

Pages and auth:

| Method | Path | Purpose |
| --- | --- | --- |
| `GET` | `/`, `/index.html` | signed-out landing/sign-in page, or the signed-in dashboard (`window.__HOME`) or board (`window.__CFG`) |
| `GET` | `/privacy` | privacy page |
| `GET` | `/j/:token` | accept an invite link (signed-out visitors see sign-in first) |
| `POST` | `/api/auth/google` | body `{ credential, next? }`; verifies the Google ID token and sets `crab_session` |
| `POST` | `/api/auth/logout` | clears `crab_session` |

Boards:

| Method | Path | Purpose |
| --- | --- | --- |
| `GET` | `/api/me` | `{ user, boards, owned, cap }` (signed out: `{ user: null, boards: [] }`) |
| `GET` | `/api/boards/live` | `{ "<board>": <connected peer count> }` for the signed-in user's boards; `{}` signed out |
| `POST` | `/api/boards` | body `{ name, title }`; create a board (signed in); cap is `429` with `limit`, taken name is `409` |
| `GET` | `/api/board/meta?board=...` | board title/owner/role/level/capabilities, signed-in flag and member profiles |
| `POST` | `/api/board/member` | body `{ email, role }`; owner adds/changes a member (`editor` or `viewer`) |
| `DELETE` | `/api/board/member?board=...&email=...` | owner removes a member; any signed-in member can remove/leave themselves |
| `POST` | `/api/board/invite` | body `{ role }`; owner (editor/viewer) or editor (viewer only) gets `{ url, role, expiresAt }` |
| `POST` | `/api/board/rename` | body `{ title }`; owner renames (empty title -> `400`) |
| `POST` | `/api/board/delete` | body `{ confirm: "<board id>" }`; signed-in owner wipes the room then removes the board |

Scene, files, thumbnails and history:

| Method | Path | Purpose |
| --- | --- | --- |
| `GET` | `/api/scene?board=...` | `{ rev, elements, files, appState }` (v1-compatible scene view) |
| `POST` | `/api/save?board=...` | body `{ elements?, files?, appState? }` (missing `elements` = `[]`); edit only, returns `{ rev }`; viewer -> `403 read-only`; invalid patch -> `400 invalid-patch` (optional `invalidIds`); malformed JSON -> `400 bad json`; body > 16 MiB -> `413 save too large` |
| `WS` | `/api/ws?board=...[&k=...]` | WebSocket sync; add `&v=2` for the v2 protocol, omit for v1 |
| `GET` | `/api/file?board=...&id=...` | stored file JSON body, private immutable cache (`max-age=31536000`) |
| `PUT` | `/api/file?board=...&id=...` | edit only; body `{ mimeType, dataURL, created, ... }` (JSON, <= 2 MB; otherwise `413`) |
| `GET` | `/api/board/thumb?board=...` | `image/svg+xml` thumbnail with the restrictive CSP (`no-store`; `404` if none) |
| `PUT` | `/api/board/thumb?board=...` | edit only; SVG <= 80 KB; unsafe SVG returns `400` |
| `GET` | `/api/board/history?board=...` | `{ snapshots: [{ id, at, by, count }] }`, newest first (up to 50) |
| `GET` | `/api/board/history/:id?board=...` | `{ id, at, by, count, elements }` for one snapshot |
| `POST` | `/api/board/restore?board=...` | edit only; body `{ snapshotId }`; snapshots current state first, restores versions, returns `{ ok, seq, undoSnapshotId, snapshotId, by }` |

## WebSocket protocols

Open `wss://<host>/api/ws?board=<id>` (plus `&k=<key>` for key links; browsers also send the
session/key cookies). Add `&v=2` for v2. A v1 room ignores `v=2` and replies with a v1 `init`, so
the client falls back to v1. v1 and v2 sockets can be connected to the same room at once.

### v1 (compatibility)

Used by old tabs and available for rollback; a v1 `save` treats its elements as a patch (merged
by version), while v1 sockets receive a whole `scene` after every change. A save that changes
nothing (`elements` all lose to stored versions, files identical, appState identical) still
returns `saved` and echoes the scene but keeps the current `rev` and `seq` instead of advancing
them; a save with no `elements` defaults to `[]`, and a file or appState change still advances
both. An invalid save returns `{ type: "error", error: "invalid-patch", invalidIds? }` without
writing; v1 never sends `split`. A raw save frame over 16 MiB gets the same error before parsing.

| Direction | Message | Meaning |
| --- | --- | --- |
| client -> room | `{ type: "save", elements, files?, appState? }` | whole-drawing save; viewers get `{ type: "error", error: "read-only" }` |
| client -> room | `{ type: "ping" }` | liveness check -> `pong` |
| room -> client | `{ type: "init", level, rev, elements, files, appState }` | initial scene on connect |
| room -> client | `{ type: "scene", rev, elements, files }` | broadcast after a save |
| room -> client | `{ type: "saved", rev }` | reply to the author of a `save` |
| room -> client | `{ type: "error", error }` | refused write or other error |
| room -> client | `{ type: "deleted" }` | board was deleted; socket then closes with `4404` |
| room -> client | `{ type: "pong" }` | reply to `ping` |

### v2

Authoritative TypeScript types are in `shared/protocol.ts`. A `patch` merges per element: an
incoming element wins if `version > stored.version`, or on an equal version if
`versionNonce < stored.versionNonce` (the same tie-break as Excalidraw's
`reconcileElements`). Only winning elements are stored and broadcast; `seq` (and `rev`) increases
only when at least one element wins, and a losing or empty valid patch is acked with the current
`seq` without a bump or broadcast. Clients send only elements whose version changed; deletions are
elements with `isDeleted: true`, and the browser batches outgoing patches roughly every 120 ms.
A valid v2 patch is acknowledged even when no elements win; an invalid patch gets
`{ type: "error", error: "invalid-patch", invalidIds?, split? }` without an ack or state change.
Individual element violations list up to 20 offending element ids in `invalidIds`; aggregate
violations (more than 2000 elements or over 2 MiB of elements) set `split: true` so the client
can send smaller batches. A raw v2 frame over 4 MiB is rejected as `invalid-patch` with
`split: true` only if it is a `patch`; oversized non-patch frames are ignored. Replies are queued
with acks/saved in receive order. When a v2 patch is stored, the room builds the v1 whole-scene
echo only if at least one legacy v1 socket is connected.

Client -> room:

| Message | Fields | Meaning |
| --- | --- | --- |
| `patch` | `{ elements }` | changed elements only; room applies the version/nonce merge, stores winners, broadcasts them to other v2 sockets and acks the sender |
| `cursor` | `{ x, y, tool: "pointer" \| "laser", sel? }` | scene coordinates; never stored; fanned out to other v2 sockets; clients send at most 20/s and the room caps each socket at 25/s (rolling limit) |
| `idle` | `{}` | stop showing this socket's cursor |
| `ping` | `{}` | liveness check -> `pong` |

Room -> client:

| Message | Fields | Meaning |
| --- | --- | --- |
| `init` | `{ v: 2, level, seq, elements, fileIds, appState, you, peers }` | initial scene, monotonic sequence, ids of files stored in the room and connected peers |
| `patch` | `{ seq, from, elements }` | elements that won the merge, sent to other v2 sockets (`from` is the sender's peer id; `"restore"` for a restore) |
| `ack` | `{ seq }` | sent to the author once a patch is stored (also sent when no elements won) |
| `peer-join` | `{ peer }` | a peer connected; `peer` is `{ id, name, color, picture?, level, guest }` |
| `peer-leave` | `{ id }` | a peer disconnected |
| `cursor` | `{ id, x, y, tool, sel? }` | another peer's cursor |
| `idle` | `{ id }` | another peer's cursor went idle |
| `restored` | `{ seq, snapshotId, by }` | a history snapshot was restored; a `patch` with the restored elements follows |
| `deleted` | `{}` | board was deleted; socket closes with `4404` |
| `error` | `{ error, invalidIds?, split? }` | e.g. `read-only` for a viewer patch, or `invalid-patch` with optional hints |
| `pong` | `{}` | reply to `ping` |

Peer ids are per-socket, so one user with two tabs appears as two peers; colors are derived from
the email (random for key-link guests) and display names are public (not raw email addresses).

## Storage, migration and rollback limitations

`BoardRoom` storage is Durable Object SQLite (`worker/room/store.ts`):

    el   (id, version, nonce, deleted, at, json)     one row per element
    file (id, mime, created, data)                   file JSON body, <= 2 MB each
    snap (id, at, by, count, gz)                     gzipped scene snapshots, 50 newest kept
    kv   (k, v)                                      seq, rev, appState, thumb, lastSnapAt, migrated, ...

Snapshots: after a change the room sets a 30-second alarm; the alarm snapshots if anything
changed. A change also snapshots immediately when there is no snapshot yet or the last one is
more than 5 minutes old. Snapshots contain live (non-deleted) elements, are gzipped, and only the
50 newest are retained. Restoring a snapshot first snapshots the current state (the returned
`undoSnapshotId`), then writes each snapshot element once with `version = stored version + 1` and a
fresh nonce (duplicate ids in a malformed snapshot payload are ignored rather than written
twice), marks shapes absent from the snapshot as deleted, bumps `seq`/`rev`, and broadcasts
`restored` followed by a `patch`. Deleted-element tombstones older than 7 days are compacted
during the history alarm: their `json` payload is cleared and `at` reset, while `id`, `version`,
`nonce` and `deleted` stay in `el`. Compaction is permanent — rows are never deleted afterwards,
so `el` keeps one row per element id the board has ever seen. Compacted tombstones are omitted
from scenes and snapshots but still participate in merge version lookups, so stale replays lose
and a restore bumps above the last deleted version.

Version lookups for incoming patches query only the ids those patches mention, with `IN`
statements chunked at 100 bound parameters (both v1 saves and v2 patches), instead of scanning
the whole `el` table.

Migration from the old room storage: on first load/use, if `kv.migrated` is not set and a legacy
KV `doc` value exists, the room imports its elements (applying the same winning-version rule),
files, `appState` and `rev` in one transaction and sets `migrated = 1`. The import is idempotent
and transaction-safe on restart. **The legacy `doc` value is intentionally retained, never
updated and never deleted by the current code** (one release of rollback compatibility). Old
`snap:` KV revisions are not imported; new history lives in the `snap` table.

Rollback limitations:

- `npx wrangler rollback` (production) rolls back only Worker code/version, not Durable Object
  storage. Class names and migration tags must stay unchanged.
- After migration, every new element, file, thumbnail, snapshot and sequence lives only in the
  SQLite tables. The legacy `doc` still holds only the pre-migration scene.
- Rolling the Worker back after post-migration writes therefore reads the stale legacy `doc`
  state: boards revert to their pre-migration content and post-migration edits, files, thumbnails
  and snapshots are not visible to the old code. There is no automatic down-migration; treat a
  rollback as an emergency read-old-state fallback, not a lossless undo. Take a backup first.
- The v1 WebSocket protocol and v1 HTTP scene/save endpoints stay supported for one release so
  old tabs and rolled-back clients keep working; new clients use v2 when available and fall back
  to v1 if the room answers with a v1 `init`.

## Backups

`scripts/backup-boards.mjs` is a read-only export that uses authenticated `GET` requests only.
It writes private files (directory mode `0700`, files mode `0600`): `registry.json` (the
`/api/me` response), `boards/<name>/scene.json` for each visible board, and `manifest.json` with
sizes/counts and SHA-256 hashes. It refuses to write inside the repository and refuses to
overwrite existing files, so use a new directory per backup.

    BASE=https://board.mairapvipproforsure.id.vn \
    CRAB_SESSION_FILE=~/crab-board/.backup-session \
      node scripts/backup-boards.mjs --out ~/crab-board/backup-2026-12-18

    # or: CRAB_SESSION='crab_session=<value>' (or just the cookie value)
    # optional: --boards dsa,other   default: every board visible to the session

The script accepts only the production host, the preview host or localhost over HTTPS, never
prints the session or scene contents, and uses the session only against `BASE`. It does not mint
sessions and does not read server-side history snapshots or restore them: each `scene.json` is
the current `/api/scene` view of a board visible to that session (owner/member), and deleted
boards are not included. Obtain the authenticated `crab_session` cookie from the operator/lead
for production; `scripts/mint-session.mjs` is preview-only.

## Scripts

| Script | Purpose |
| --- | --- |
| `scripts/deploy.sh preview\|production` | build, deploy and upload Worker secrets (`npm run deploy:preview` / `deploy:prod`) |
| `scripts/smoke.sh` | read-only smoke checks against `BASE` (default production); reads keys from `$CRAB_SECRETS_DIR` |
| `scripts/verify-access.py` | access-control checks against `BASE` using a random board id; verifies viewer and no-key writes are refused |
| `scripts/backup-boards.mjs` | private read-only board scene backup (see Backups) |
| `scripts/mint-session.mjs` | mint a short-lived preview-only test `crab_session` cookie using `.keys.preview`; refuses production and non-preview hosts |
| `import-scenes.py`, `prune-elements.py`, `set-text.py` | legacy scene-maintenance helpers calling `/api/scene` and `/api/save`; not part of deploy or tests |

Smoke and access checks:

    BASE=https://crab-board-preview.traipupgmobile.workers.dev scripts/smoke.sh
    BASE=https://crab-board-preview.traipupgmobile.workers.dev python3 scripts/verify-access.py

`BASE` defaults to `https://board.mairapvipproforsure.id.vn` and must be a bare origin. `smoke.sh`
checks the privacy page, signed-out landing page, edit/view board shells and asset manifest,
scene reads, signed-out `/api/me`, one forged Google token rejection and a bad invite page; all
checks are read-only GETs except the expected-rejected auth POST. `verify-access.py` checks the
view key can read but cannot write (`403 read-only`), no-key scene/save refusal, edit-key read,
forged auth rejection, create/meta/delete without a session refusal, and no-access board page.
Neither script logs response bodies, keys or secrets; both exit non-zero on failure.

Preview-only session minting:

    BASE=https://crab-board-preview.traipupgmobile.workers.dev \
      node scripts/mint-session.mjs --email preview-e2e-owner@example.test --minutes 30

It reads `SESSION_SECRET` from `$CRAB_SECRETS_DIR/.keys.preview`, prints `crab_session=...` (or
the raw token with `--raw`) to stdout and warns on stderr. Never commit, log or share the output,
and never point it at production (the script refuses).

## Testing

    npm ci
    npm run typecheck
    npm test
    npm run build

- `npm test` runs Vitest Worker tests in `tests/worker` inside workerd with the real
  `wrangler.jsonc` bindings and fixed test secrets from `vitest.config.ts` (no real secrets):
  access matrix, auth, boards/roles/invites, pages and SPA shell, persistence/migration, merge
  cases, room v2, WebSockets, files/thumbnail sanitizer, history/restore, and client sync.
- `npm run typecheck` runs `wrangler types` then TypeScript for the app, worker and node configs.
- `npm run build` builds the Worker and client with Vite, including local Excalidraw fonts/data.
- `.github/workflows/ci.yml` runs `npm ci`, `npm run typecheck`, `npm test` and `npm run build` on
  pushes and pull requests, with no deploy step and no secrets.

End-to-end tests (`npm run e2e`, Playwright; not part of the default check above) are split:

- **Local mode** (no `BASE_URL`): `playwright.config.ts` starts Vite on `http://127.0.0.1:5199`
  with fixed dummy keys (`test-edit-key`, `test-view-key`, test session secret) and runs the
  local board, dashboard, presence and command palette specs (which use the development-only `window.__api` hook; production
  and preview builds do not expose it). It launches `/usr/bin/google-chrome` when present, or
  the Playwright-managed browser.
- **Preview mode** (`BASE_URL=https://crab-board-preview.traipupgmobile.workers.dev npm run e2e`):
  runs `preview*.spec.ts` against the preview Worker using `.keys.preview` from
  `$CRAB_SECRETS_DIR`, creates and deletes ephemeral `e2e-*` boards through the API, and blocks
  requests outside the preview origin. The config and fixtures refuse production and any
  non-preview host before starting a browser.

No browser E2E run is required for the static/unit/build validation; run preview E2E at the
preview gate with the preview secrets.
