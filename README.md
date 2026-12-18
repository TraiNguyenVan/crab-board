# Crab Board

A small shared [Excalidraw](https://excalidraw.com) board server that runs on Cloudflare Workers.
Several people can draw on the same board at once, and access is controlled per board:
a Google sign-in decides who is an owner, an editor or a viewer, and the older keyed
links still work for people who just need a link.

    https://board.mairapvipproforsure.id.vn          # landing page / sign-in
    https://board.mairapvipproforsure.id.vn/?board=dsa
    https://board.mairapvipproforsure.id.vn/privacy

## How access works

Two independent ways in, resolved per request in `src/index.js`:

| Access | How it is granted | Can read | Can write | Can share |
| --- | --- | --- | --- | --- |
| `?k=<BOARD_KEY>` | secret edit key in the URL | yes | yes | no |
| `?k=<VIEW_KEY>` | secret view key in the URL | yes | no | no |
| owner | Google account that created the board | yes | yes | yes (and changes roles) |
| editor | invited by the owner | yes | yes | yes (viewer links only) |
| viewer | invited by the owner | yes | no | no |

The key is also stored as an HttpOnly cookie after the first visit, so a link works
without keeping `?k=` in the address bar.

Roles live in the `Registry` Durable Object (`src/registry.js`): one record per board
holding the owner, a map of `email -> role`, and invite tokens. The `BoardRoom`
Durable Object (`src/room.js`) only ever sees the level the Worker computed, and it
refuses `save` messages from a socket whose level is `view` — so a viewer cannot
write even if they modify the page.

## Google sign-in

The browser gets a Google ID token through Google Identity Services and posts it to
`POST /api/auth/google`. `src/auth.js` verifies the token against Google's JWKS
(signature, `iss`, `aud`, expiry, verified email) and then mints the app's own
HMAC-signed session cookie. No Google client secret is stored — the ID token is the
whole proof, and the `aud` check pins it to this app's client id.

`GOOGLE_CLIENT_ID` is in `wrangler.jsonc` (it is public by design). `SESSION_SECRET`
is a Worker secret; rotate it to sign everybody out.

## Layout

    src/index.js       router, access resolution, JSON API, Google callback
    src/auth.js        Google ID-token verification + session cookies
    src/registry.js    Registry Durable Object: users, boards, members, invites
    src/room.js        BoardRoom Durable Object: scene, revisions, WebSocket fan-out
    src/pages.js       landing page, privacy page, board shell
    public/            Excalidraw build (app.js, app.css, fonts) + the account bar UI
    scripts/deploy.sh  build and deploy preview or production, push secrets
    scripts/smoke.sh   read-only checks against the live deployment
    set-text.py        upsert text elements with every field the renderer needs
    prune-elements.py  drop elements by id (malformed ones blank the canvas)

`public/app.js` and `public/app.css` are a prebuilt Excalidraw bundle (source of the
custom WebSocket wrapper: `../excalidraw-board/build/app-ws.jsx`). They are committed
so a clone can deploy as-is.

## Setup

    npm ci
    scripts/deploy.sh preview       # crab-board-preview on workers.dev
    scripts/deploy.sh production    # board.mairapvipproforsure.id.vn

Secrets never live in the repo. They sit in `$CRAB_SECRETS_DIR` (default
`~/crab-board`): `.cfenv` exports `CLOUDFLARE_API_TOKEN` and `CLOUDFLARE_ACCOUNT_ID`,
`.keys` holds `BOARD_KEY`, `VIEW_KEY` and `SESSION_SECRET` for production, and
`.keys.preview` holds the same three for the preview worker. A missing preview keys
file is generated on the first preview deploy; production keys are never generated.
`scripts/deploy.sh` builds through Vite, deploys, then pushes the three Worker secrets.

Check a deployment:

    BASE=<url> scripts/smoke.sh
    BASE=<url> python3 scripts/verify-access.py

Both read keys from `$CRAB_SECRETS_DIR`, using `.keys.preview` when `BASE` is not the
production host. `BASE` defaults to `https://board.mairapvipproforsure.id.vn`.

The Google client id goes in `wrangler.jsonc` under `vars`.

The hostname is attached as a zone route (`POST /zones/<zone>/workers/routes` with
pattern `board.mairapvipproforsure.id.vn/*`), not as a Worker custom domain: the
custom-domain endpoint rejects API-token auth with `10405`.

## API

    GET    /                     landing (signed out) or the board
    GET    /privacy              privacy policy
    GET    /j/:token             accept an invite link
    POST   /api/auth/google      {credential} -> session cookie
    POST   /api/auth/logout
    GET    /api/me               session user + their boards
    POST   /api/boards           {name,title} create a board
    GET    /api/board/meta       members, roles, capabilities for one board
    POST   /api/board/member     {email,role} add or change a member (owner)
    DELETE /api/board/member     ?email= remove a member (owner) or leave (self)
    POST   /api/board/invite     {role} -> invite URL, valid 14 days
    POST   /api/board/rename     {title} (owner; empty title -> 400)
    POST   /api/board/delete     {confirm: <board id>} (owner, signed in; a ?k= key never deletes)
    GET    /api/scene            {rev,elements,files,appState}
    POST   /api/save             {elements,files} -> {rev}   (edit only)
    WS     /api/ws               init + broadcast of every save

## Managing boards

The landing page lists your boards with **Rename** and **Delete** (owner) or **Leave**
(editor/viewer), and shows how many of your board slots are used. Inside a board, the
Share dialog has the same actions. Delete is permanent: the owner must type the board id,
the `BoardRoom` object is wiped (scene, snapshots, open sockets get `deleted` and close
with 4404), then the Registry record and the board's invite tokens are removed. The wipe
happens first so that whoever claims the name later starts from an empty canvas.

## Notes

- One Durable Object per board serialises writes, so two editors never race a file.
  The previous 24 revisions stay in the object's storage under `snap:`.
- Elements must carry every field Excalidraw expects. A text element without
  `originalText`/`lineHeight` makes the client compute NaN metrics, which blanks the
  whole canvas and shows `NaN%` in the zoom control — that is what `set-text.py`
  exists to avoid.
- Everything here fits Cloudflare's free tier: Workers, one SQLite-backed Durable
  Object per board, and the Google client id costs nothing.
- `?board=` must match `[a-z0-9][a-z0-9_-]{0,31}`; the default board name is `board`.
