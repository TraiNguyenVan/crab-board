/**
 * BoardRoom: one Durable Object per board, serialising every write.
 *
 * The object never authenticates anything itself — the Worker decides the level
 * ("edit" or "view") and passes it in x-board-level / the socket attachment.
 * A viewer socket is refused on write, so a patched client cannot bypass it.
 */

import { json } from "../http";
import type { SceneDoc, SceneView } from "../types";

interface SocketAttachment {
  level?: string;
  who?: string;
}

export class BoardRoom {
  private ctx: DurableObjectState;
  private env: Env;
  private doc: SceneDoc | null = null;

  constructor(ctx: DurableObjectState, env: Env) {
    this.ctx = ctx;
    this.env = env;
  }

  async current(): Promise<SceneDoc> {
    if (this.doc) return this.doc;
    const saved = await this.ctx.storage.get<SceneDoc>("doc");
    this.doc = saved || { rev: "0", elements: [], files: {} };
    return this.doc;
  }

  /** Scene as the client should see it: fill in appState keys Excalidraw needs. */
  view(doc: SceneDoc): SceneView {
    const app: Record<string, unknown> =
      doc && doc.appState && typeof doc.appState === "object"
        ? { ...(doc.appState as Record<string, unknown>) }
        : {};
    const zoom =
      typeof app.zoom === "number"
        ? { value: app.zoom }
        : app.zoom && typeof app.zoom === "object"
          ? app.zoom
          : null;
    const zoomObj = zoom as { value?: unknown } | null;
    return {
      ...doc,
      appState: {
        viewBackgroundColor: "#ffffff",
        ...app,
        zoom: zoom && Number.isFinite(zoomObj?.value) ? zoom : { value: 1 },
        scrollX: Number.isFinite(app.scrollX as number) ? app.scrollX : 0,
        scrollY: Number.isFinite(app.scrollY as number) ? app.scrollY : 0,
      },
    };
  }

  async fetch(req: Request): Promise<Response> {
    const url = new URL(req.url);
    const level = req.headers.get("x-board-level") || "view";
    const who = req.headers.get("x-user-email") || "";

    // Internal only: the Worker never forwards this path from a browser request.
    if (url.pathname === "/internal/wipe" && req.method === "POST") {
      for (const ws of this.ctx.getWebSockets()) {
        try {
          ws.send(JSON.stringify({ type: "deleted" }));
          ws.close(4404, "board deleted");
        } catch {
          // socket already gone
        }
      }
      await this.ctx.storage.deleteAll();
      this.doc = null;
      return json({ ok: true });
    }

    if (url.pathname === "/api/ws") {
      if ((req.headers.get("Upgrade") || "").toLowerCase() !== "websocket") {
        return json({ error: "expected websocket" }, 400);
      }
      const pair = new WebSocketPair();
      const [client, server] = Object.values(pair);
      this.ctx.acceptWebSocket(server);
      server.serializeAttachment({ level, who });
      server.send(JSON.stringify({ type: "init", level, ...this.view(await this.current()) }));
      return new Response(null, { status: 101, webSocket: client });
    }

    if (url.pathname === "/api/scene") {
      return json(this.view(await this.current()));
    }

    if (url.pathname === "/api/save" && req.method === "POST") {
      if (level === "view") return json({ error: "read-only" }, 403);
      let body: unknown;
      try {
        body = await req.json();
      } catch {
        return json({ error: "bad json" }, 400);
      }
      const doc = await this.commit(body);
      return json({ rev: doc.rev });
    }

    return json({ error: "not found" }, 404);
  }

  /** Write a new revision, snapshot the old one, tell every other socket. */
  async commit(input: unknown): Promise<SceneDoc> {
    const { elements, files, appState } = input as {
      elements?: unknown;
      files?: unknown;
      appState?: unknown;
    };
    const prev = await this.current();
    const rev = String(Date.now()) + String(Math.floor(Math.random() * 1000)).padStart(3, "0");
    const doc: SceneDoc = {
      rev,
      elements: Array.isArray(elements) ? elements : [],
      files: (files || {}) as Record<string, unknown>,
      appState: appState || { viewBackgroundColor: "#ffffff" },
    };
    if (prev.rev !== "0") {
      await this.ctx.storage.put("snap:" + prev.rev, prev);
      const keys = (await this.ctx.storage.list({ prefix: "snap:" })).keys();
      const all = [...keys];
      if (all.length > 24) {
        for (const old of all.slice(0, all.length - 24)) await this.ctx.storage.delete(old);
      }
    }
    await this.ctx.storage.put("doc", doc);
    this.doc = doc;
    const msg = JSON.stringify({ type: "scene", rev: doc.rev, elements: doc.elements, files: doc.files });
    for (const ws of this.ctx.getWebSockets()) {
      try {
        ws.send(msg);
      } catch {
        // socket already gone
      }
    }
    return doc;
  }

  async webSocketMessage(ws: WebSocket, raw: string | ArrayBuffer): Promise<void> {
    let m: { type?: string; [key: string]: unknown };
    try {
      m = JSON.parse(typeof raw === "string" ? raw : new TextDecoder().decode(raw)) as {
        type?: string;
        [key: string]: unknown;
      };
    } catch {
      return;
    }
    const att = (ws.deserializeAttachment() as SocketAttachment | null) || {};
    if (m.type === "save") {
      if (att.level === "view") {
        ws.send(JSON.stringify({ type: "error", error: "read-only" }));
        return;
      }
      const doc = await this.commit(m);
      ws.send(JSON.stringify({ type: "saved", rev: doc.rev }));
    } else if (m.type === "ping") {
      ws.send(JSON.stringify({ type: "pong" }));
    }
  }

  async webSocketClose(ws: WebSocket): Promise<void> {
    try {
      ws.close();
    } catch {
      // already closed
    }
  }
}
