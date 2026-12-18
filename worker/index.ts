/**
 * Crab Board: shared Excalidraw boards on Cloudflare Workers.
 *
 *   GET  /                     landing (signed out) or board (signed in / key)
 *   GET  /privacy              privacy policy (needed for the OAuth brand)
 *   GET  /j/:token             accept an invite link
 *   POST /api/auth/google      verify Google ID token, mint session cookie
 *   POST /api/auth/logout
 *   GET  /api/me               session user + their boards
 *   POST /api/boards           create a board (owner)
 *   GET  /api/board/meta       members + roles for one board
 *   POST /api/board/member     add or change a member (owner)
 *   DEL  /api/board/member     remove a member (owner) or leave (self)
 *   POST /api/board/invite     mint an invite link (owner/editor)
 *   POST /api/board/rename     {title} (owner)
 *   POST /api/board/delete     {confirm: <board id>} wipe scene + registry record (owner)
 *   GET  /api/scene            {"rev","elements","files"}
 *   POST /api/save             {"elements","files"} -> {"rev"}   (edit only)
 *   WS   /api/ws               init + live broadcast of every save
 *
 * Access is decided per board: an owner/editor/viewer from the Registry
 * Durable Object, or the legacy keyed link (?k=). The BoardRoom object only
 * ever trusts the level the Worker hands it, and refuses writes to viewer
 * sockets, so a viewer cannot write even with a patched page.
 */

import { Hono, type Context } from "hono";
import type { AppEnv } from "./access";
import { accessFor, withAccess } from "./access";
import { errorText, html, json } from "./http";
import { privacyPage } from "./pages/privacy";
import { authRoutes } from "./routes/auth";
import { boardRoutes } from "./routes/board";
import { createBoard, liveCounts, me } from "./routes/boards";
import { joinRoute, rootRoute } from "./routes/pages";
import { forwardHandler, forwardToRoom, sceneRoutes } from "./routes/scene";
import { Registry } from "./registry";
import { BoardRoom } from "./room/room";

export { BoardRoom, Registry };

const app = new Hono<AppEnv>();

const assetFallback = (c: Context<AppEnv>): Promise<Response> => c.env.ASSETS.fetch(c.req.raw);

app.all("/privacy", () => html(privacyPage()));
// Hono's wildcard also matches the bare prefix; legacy only matched paths
// starting with "/j/" and "/api/" (a bare "/j" or "/api" goes to assets).
app.all("/j", assetFallback);
app.all("/j/*", joinRoute);
app.all("/", rootRoute);
app.all("/index.html", rootRoute);

app.route("/api/auth", authRoutes);
app.all("/api/me", me);
app.get("/api/boards/live", liveCounts);
app.post("/api/boards", createBoard);
app.route("/api/board", boardRoutes);
app.route("/api", sceneRoutes);

app.all("/api", assetFallback);
// Any unmatched /api/* request still goes through the same access check and
// is then forwarded to the board room (which answers 404 for unknown paths).
app.all("/api/*", withAccess, forwardHandler);

app.notFound(async (c) => {
  if (c.req.path.startsWith("/api/")) {
    const url = new URL(c.req.url);
    c.set("acc", await accessFor(c.env, c.req.raw, url));
    return forwardToRoom(c);
  }
  return c.env.ASSETS.fetch(c.req.raw);
});

app.onError((err) => json({ error: errorText(err) }, 500));

export default app;
