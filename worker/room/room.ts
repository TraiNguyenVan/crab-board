/**
 * BoardRoom: one Durable Object per board, serialising every write.
 *
 * The Worker decides the access level ("edit" or "view") and passes it in
 * x-board-level / the socket attachment. The room never trusts the client:
 * viewer sockets and viewer HTTP writes are refused here too.
 *
 * Storage is SQLite rows (see store.ts), with legacy v1 `doc` imported once
 * and retained for one release. v1 and v2 sockets can be connected at the same
 * time; v1 saves are merged as patches and v1 sockets receive whole scenes.
 */

import type { C2S, El, Level, Peer, S2C } from "../../shared/protocol";
import { json } from "../http";
import type { SceneDoc, SceneView } from "../types";
import {
  MAX_FILE_BYTES,
  MAX_THUMB_BYTES,
  THUMB_CSP,
  parseFileBody,
  legacyFileBody,
  svgRejection,
} from "./files";
import {
  SNAPSHOT_LIMIT,
  TOMBSTONE_TTL_MS,
  alarmAt,
  gunzipSnapshot,
  gzipSnapshot,
  shouldSnapshotNow,
  snapshotElements,
} from "./history";
import { mergePatch, normalizeEl, validatePatch } from "./merge";
import { CursorLimiter, makePeer, parseCursor, publicName } from "./presence";
import { RoomStore } from "./store";

interface SocketAttachment {
  level?: string;
  who?: string;
  peer?: Peer;
}

type Incoming = { type?: string; [key: string]: unknown };

interface ParsedV1Save {
  elements: El[];
  files: Record<string, unknown> | null;
  appState: Record<string, unknown> | null;
}

const decoder = new TextDecoder();

function parseV1Save(input: unknown): ParsedV1Save | null {
  if (!input || typeof input !== "object" || Array.isArray(input)) return null;
  const body = input as Record<string, unknown>;
  const patch = validatePatch(body.elements);
  if (!patch.ok) return null;
  const files =
    body.files && typeof body.files === "object" && !Array.isArray(body.files)
      ? (body.files as Record<string, unknown>)
      : null;
  const appState =
    body.appState && typeof body.appState === "object" && !Array.isArray(body.appState)
      ? (body.appState as Record<string, unknown>)
      : null;
  return { elements: patch.elements, files, appState };
}

function decodeHeader(value: string | null): string {
  if (!value) return "";
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

function finiteString(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const s = value.trim();
  return s ? s : null;
}

export class BoardRoom {
  private ctx: DurableObjectState;
  private env: Env;
  private store: RoomStore;
  private readonly limiter = new CursorLimiter(25);
  private readonly closedPeers = new Set<string>();
  private chain: Promise<unknown> = Promise.resolve();

  constructor(ctx: DurableObjectState, env: Env) {
    this.ctx = ctx;
    this.env = env;
    this.store = new RoomStore(ctx);
    this.ctx.blockConcurrencyWhile(async () => {
      this.store.initSchema();
      await this.store.importLegacyIfNeeded();
    });
  }

  private async ready(): Promise<void> {
    this.store.initSchema();
    await this.store.importLegacyIfNeeded();
  }

  /** Serialise state mutations (including async snapshot compression). */
  private exclusive<T>(fn: () => Promise<T> | T): Promise<T> {
    const run = this.chain.then(fn, fn);
    this.chain = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  }

  private boardName(): string {
    return this.ctx.id.name || "";
  }

  // ---------------------------------------------------------- scene views

  private normalizeAppState(app: Record<string, unknown>): Record<string, unknown> {
    const zoom = typeof app.zoom === "number" ? { value: app.zoom } : app.zoom && typeof app.zoom === "object" ? app.zoom : null;
    const zoomObj = zoom as { value?: unknown } | null;
    return {
      viewBackgroundColor: "#ffffff",
      ...app,
      zoom: zoom && Number.isFinite(zoomObj?.value) ? zoom : { value: 1 },
      scrollX: Number.isFinite(app.scrollX as number) ? app.scrollX : 0,
      scrollY: Number.isFinite(app.scrollY as number) ? app.scrollY : 0,
    };
  }

  private v1Scene(): SceneView {
    return {
      rev: this.store.getRev(),
      elements: this.store.getElements(),
      files: this.store.getFiles(),
      appState: this.normalizeAppState(this.store.getAppState()),
    };
  }

  private v2Init(level: Level, peer: Peer, exclude: WebSocket): S2C {
    const peers: Peer[] = [];
    for (const ws of this.ctx.getWebSockets()) {
      if (ws === exclude) continue;
      const att = this.attachment(ws);
      if (att.peer) peers.push(att.peer);
    }
    return {
      type: "init",
      v: 2,
      level,
      seq: this.store.getSeq(),
      elements: this.store.getElements(),
      fileIds: this.store.getFileIds(),
      appState: this.normalizeAppState(this.store.getAppState()),
      you: peer,
      peers,
    };
  }

  // ------------------------------------------------------------- sockets

  private attachment(ws: WebSocket): SocketAttachment {
    try {
      return (ws.deserializeAttachment() as SocketAttachment | null) || {};
    } catch {
      return {};
    }
  }

  private isV2(ws: WebSocket): boolean {
    try {
      return this.ctx.getTags(ws).includes("v2");
    } catch {
      return false;
    }
  }

  private send(ws: WebSocket, msg: unknown): void {
    try {
      ws.send(JSON.stringify(msg));
    } catch {
      // socket already gone
    }
  }

  private broadcastV2(msg: unknown, except?: WebSocket): void {
    const raw = JSON.stringify(msg);
    for (const ws of this.ctx.getWebSockets()) {
      if (ws === except || !this.isV2(ws)) continue;
      try {
        ws.send(raw);
      } catch {
        // socket already gone
      }
    }
  }

  /** Build and broadcast the v1 whole scene only when a legacy socket is attached. */
  private broadcastV1Scene(): void {
    const legacy: WebSocket[] = [];
    for (const ws of this.ctx.getWebSockets()) {
      if (!this.isV2(ws)) legacy.push(ws);
    }
    if (!legacy.length) return;
    const scene = this.v1Scene();
    const raw = JSON.stringify({
      type: "scene",
      rev: scene.rev,
      elements: scene.elements,
      files: scene.files,
    });
    for (const ws of legacy) {
      try {
        ws.send(raw);
      } catch {
        // socket already gone
      }
    }
  }

  private actorFromHeaders(req: Request): { level: Level; who: string; guest: boolean; name: string } {
    const level: Level = req.headers.get("x-board-level") === "edit" ? "edit" : "view";
    const who = req.headers.get("x-user-email") || "";
    const guestHeader = req.headers.get("x-user-guest");
    const guest = guestHeader === null ? !who : guestHeader === "1";
    const rawName = decodeHeader(req.headers.get("x-user-name"));
    const name = publicName(rawName, who, guest);
    return { level, who, guest, name };
  }

  private makePeerFor(req: Request): { level: Level; who: string; guest: boolean; peer: Peer } {
    const actor = this.actorFromHeaders(req);
    const picture = decodeHeader(req.headers.get("x-user-picture"));
    const peer = makePeer({
      level: actor.level,
      guest: actor.guest,
      who: actor.who,
      name: decodeHeader(req.headers.get("x-user-name")),
      picture,
    });
    return { ...actor, peer };
  }

  // -------------------------------------------------------------- history

  private async takeSnapshot(by: string, now: number): Promise<number> {
    const elements = snapshotElements(this.store.getElements());
    const gz = await gzipSnapshot({ elements });
    let id = 0;
    this.store.transactionSync(() => {
      id = this.store.insertSnapshot(now, by || "Guest", elements.length, gz);
      this.store.trimSnapshots(SNAPSHOT_LIMIT);
      this.store.setKv("lastSnapAt", String(now));
      this.store.setKv("dirty", "0");
      this.store.deleteKv("dirtyBy");
    });
    return id;
  }

  private async recordChange(by: string, now: number): Promise<void> {
    await this.ctx.storage.setAlarm(alarmAt(now));
    const lastSnapAt = Number(this.store.getKv("lastSnapAt") || 0);
    if (shouldSnapshotNow(now, lastSnapAt)) {
      await this.takeSnapshot(by, now);
    } else {
      this.store.setKv("dirty", "1");
      this.store.setKv("dirtyBy", by || "Guest");
    }
  }

  private async touch(by: string, now: number): Promise<void> {
    const board = this.boardName();
    if (!board) return;
    const last = Number(this.store.getKv("lastTouchAt") || 0);
    if (last && now - last < 60_000) return;
    this.store.setKv("lastTouchAt", String(now));
    try {
      const stub = this.env.REGISTRY.get(this.env.REGISTRY.idFromName("global"));
      await stub.fetch(
        new Request("https://registry/touch", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ board, by: by || "Guest", at: now }),
        }),
      );
    } catch {
      // activity is best-effort
    }
  }

  async alarm(): Promise<void> {
    await this.ready();
    await this.exclusive(async () => {
      const now = Date.now();
      this.store.compactTombstonesOlderThan(now - TOMBSTONE_TTL_MS);
      if (this.store.getKv("dirty") === "1") {
        const by = this.store.getKv("dirtyBy") || "Guest";
        await this.takeSnapshot(by, now);
      } else {
        this.store.trimSnapshots(SNAPSHOT_LIMIT);
      }
    });
  }

  // --------------------------------------------------------------- writes

  private newRev(now: number, seq: number): string {
    const suffix = String(Math.abs(seq) % 1000).padStart(3, "0");
    return String(now) + suffix;
  }

  private freshNonce(...avoid: number[]): number {
    for (let i = 0; i < 8; i++) {
      const n = Math.floor(Math.random() * 0x7fffffff);
      if (!avoid.includes(n)) return n;
    }
    return (Math.abs(avoid[0] || 0) + 1) % 0x7fffffff;
  }

  private async commitV1(
    input: ParsedV1Save,
    actor: string,
    now: number,
    fromPeerId?: string,
  ): Promise<{ rev: string; winners: El[]; seq: number; changed: boolean }> {
    const incoming = input.elements;
    const files = input.files;
    const appState = input.appState;

    let winners: El[] = [];
    let seq = 0;
    let filesChanged = false;
    let appChanged = false;
    let rev = "";

    this.store.transactionSync(() => {
      const stored = this.store.getStoredVersionsFor(incoming.map((el) => el.id));
      winners = mergePatch(stored, incoming);
      this.store.writeWinners(winners, now);

      if (files) {
        for (const [key, raw] of Object.entries(files)) {
          const parsed = legacyFileBody(raw, key);
          if (!parsed) continue;
          const id = typeof parsed.id === "string" && parsed.id ? parsed.id : key;
          this.store.putFile(id, parsed);
          filesChanged = true;
        }
      }

      if (appState) {
        const before = this.store.getKv("appState");
        this.store.setAppState(appState);
        appChanged = before !== this.store.getKv("appState");
      }

      seq = this.store.nextSeq();
      rev = this.newRev(now, seq);
      this.store.setRev(rev);
    });

    const changed = winners.length > 0 || filesChanged || appChanged;
    if (winners.length > 0) await this.recordChange(actor, now);
    if (changed) await this.touch(actor, now);

    // v1 sockets always get a whole scene on a save (legacy echo behaviour).
    this.broadcastV1Scene();
    if (winners.length > 0) {
      this.broadcastV2({
        type: "patch",
        seq,
        from: fromPeerId || "v1",
        elements: winners,
      } satisfies S2C);
    }
    return { rev, winners, seq, changed };
  }

  private async handleV2Patch(ws: WebSocket, att: SocketAttachment, peer: Peer, msg: Incoming): Promise<void> {
    if (att.level === "view") {
      this.send(ws, { type: "error", error: "read-only" } satisfies S2C);
      return;
    }
    const parsed = validatePatch(msg.elements);
    if (!parsed.ok) {
      this.send(ws, { type: "error", error: "invalid-patch" } satisfies S2C);
      return;
    }
    const incoming = parsed.elements;
    const now = Date.now();

    let winners: El[] = [];
    let seq = 0;
    await this.exclusive(async () => {
      this.store.transactionSync(() => {
        const stored = this.store.getStoredVersionsFor(incoming.map((el) => el.id));
        winners = mergePatch(stored, incoming);
        if (winners.length > 0) {
          seq = this.store.nextSeq();
          this.store.writeWinners(winners, now);
          this.store.setRev(this.newRev(now, seq));
        } else {
          // Losing/empty patches do not advance the room sequence.
          seq = this.store.getSeq();
        }
      });

      // Always acknowledge a valid patch with the current seq, including no winners.
      this.send(ws, { type: "ack", seq } satisfies S2C);

      if (winners.length > 0) {
        await this.recordChange(peer.name, now);
        await this.touch(peer.name, now);
        this.broadcastV2(
          { type: "patch", seq, from: peer.id, elements: winners } satisfies S2C,
          ws,
        );
        this.broadcastV1Scene();
      }
    });
  }

  private async restoreSnapshot(
    snapshotId: number,
    actor: string,
    now: number,
  ): Promise<{ seq: number; winners: El[]; snapshotId: number; undoSnapshotId: number; by: string } | null> {
    const target = this.store.getSnapshot(snapshotId);
    if (!target) return null;
    const targetPayload = await gunzipSnapshot(target.gz as ArrayBuffer | Uint8Array);
    const targetElements = targetPayload.elements
      .map((el) => normalizeEl(el))
      .filter((el): el is El => !!el && !el.isDeleted);

    const currentLive = snapshotElements(this.store.getElements());
    const undoGz = await gzipSnapshot({ elements: currentLive });
    let undoSnapshotId = 0;
    let seq = 0;
    let winners: El[] = [];

    this.store.transactionSync(() => {
      undoSnapshotId = this.store.insertSnapshot(now, actor || "Guest", currentLive.length, undoGz);
      this.store.trimSnapshots(SNAPSHOT_LIMIT);
      this.store.setKv("lastSnapAt", String(now));

      const currentEls = this.store.getElements();
      const currentById = new Map(currentEls.map((el) => [el.id, el]));
      const targetById = new Map(targetElements.map((el) => [el.id, el]));
      // Includes compacted deleted rows (json IS NULL): a restored element must
      // still bump above its last retained version.
      const storedVersions = this.store.getStoredVersionsFor(
        targetElements.map((el) => el.id),
      );

      for (const targetEl of targetElements) {
        const current = currentById.get(targetEl.id);
        const stored = storedVersions.get(targetEl.id);
        const base = stored ? stored.version : Number(targetEl.version) || 0;
        const avoid = [
          Number(targetEl.versionNonce) || 0,
          current?.versionNonce ?? 0,
        ];
        if (stored) avoid.push(stored.versionNonce);
        const next: El = {
          ...targetEl,
          version: base + 1,
          versionNonce: this.freshNonce(...avoid),
        };
        this.store.putElement(next, now);
        winners.push(next);
      }

      for (const current of currentEls) {
        if (targetById.has(current.id)) continue;
        if (current.isDeleted) continue;
        const next: El = {
          ...current,
          version: current.version + 1,
          versionNonce: this.freshNonce(current.versionNonce),
          isDeleted: true,
        };
        this.store.putElement(next, now);
        winners.push(next);
      }

      seq = this.store.nextSeq();
      this.store.setRev(this.newRev(now, seq));
      this.store.setKv("dirty", "0");
      this.store.deleteKv("dirtyBy");
    });

    await this.ctx.storage.setAlarm(alarmAt(now));
    await this.touch(actor, now);

    const result = { seq, winners, undoSnapshotId, snapshotId: target.id, by: actor || "Guest" };
    this.broadcastV2({ type: "restored", seq, snapshotId: target.id, by: result.by } satisfies S2C);
    this.broadcastV2({
      type: "patch",
      seq,
      from: "restore",
      elements: winners,
    } satisfies S2C);
    this.broadcastV1Scene();
    return result;
  }

  // ---------------------------------------------------------------- fetch

  async fetch(req: Request): Promise<Response> {
    await this.ready();
    const url = new URL(req.url);
    const path = url.pathname;
    const actor = this.actorFromHeaders(req);

    // Internal only: the Worker never forwards these paths from a browser request.
    if (path === "/internal/wipe" && req.method === "POST") {
      return this.exclusive(async () => {
        for (const ws of this.ctx.getWebSockets()) {
          this.send(ws, { type: "deleted" });
          try {
            ws.close(4404, "board deleted");
          } catch {
            // already gone
          }
        }
        this.store.clearAll();
        await this.ctx.storage.deleteAll();
        this.closedPeers.clear();
        this.limiter.clear();
        this.store = new RoomStore(this.ctx);
        this.store.initSchema();
        return json({ ok: true });
      });
    }

    if (path === "/internal/peers") {
      return json({ count: this.ctx.getWebSockets().length });
    }

    if (path === "/api/ws") {
      if ((req.headers.get("Upgrade") || "").toLowerCase() !== "websocket") {
        return json({ error: "expected websocket" }, 400);
      }
      const v2 = url.searchParams.get("v") === "2";
      const { level, who, peer } = this.makePeerFor(req);
      const pair = new WebSocketPair();
      const [client, server] = Object.values(pair);
      this.ctx.acceptWebSocket(server, [v2 ? "v2" : "v1"]);
      server.serializeAttachment({ level, who, peer } satisfies SocketAttachment);

      if (v2) {
        server.send(JSON.stringify(this.v2Init(level, peer, server)));
        this.broadcastV2({ type: "peer-join", peer } satisfies S2C, server);
      } else {
        server.send(
          JSON.stringify({
            type: "init",
            level,
            ...this.v1Scene(),
          }),
        );
        this.broadcastV2({ type: "peer-join", peer } satisfies S2C, server);
      }
      return new Response(null, { status: 101, webSocket: client });
    }

    if (path === "/api/scene") {
      return json(this.v1Scene());
    }

    if (path === "/api/save" && req.method === "POST") {
      if (actor.level === "view") return json({ error: "read-only" }, 403);
      let body: unknown;
      try {
        body = await req.json();
      } catch {
        return json({ error: "invalid-patch" }, 400);
      }
      const parsed = parseV1Save(body);
      if (!parsed) return json({ error: "invalid-patch" }, 400);
      const now = Date.now();
      const result = await this.exclusive(() => this.commitV1(parsed, actor.name, now));
      return json({ rev: result.rev });
    }

    if (path === "/api/file") {
      const id = url.searchParams.get("id") || "";
      if (!id) return json({ error: "missing id" }, 400);
      if (req.method === "PUT") {
        if (actor.level === "view") return json({ error: "read-only" }, 403);
        const buf = await req.arrayBuffer();
        if (buf.byteLength > MAX_FILE_BYTES) return json({ error: "file too large" }, 413);
        let body: unknown;
        try {
          body = JSON.parse(decoder.decode(buf));
        } catch {
          return json({ error: "bad json" }, 400);
        }
        const file = parseFileBody(body);
        if (!file) return json({ error: "bad file" }, 400);
        await this.exclusive(() => this.store.putFile(id, file));
        return json({ ok: true });
      }
      if (req.method === "GET") {
        const file = this.store.getFile(id);
        if (!file) return json({ error: "not found" }, 404);
        return json(file, 200, { "cache-control": "private, max-age=31536000, immutable" });
      }
      return json({ error: "method not allowed" }, 405);
    }

    if (path === "/api/board/thumb") {
      if (req.method === "PUT") {
        if (actor.level === "view") return json({ error: "read-only" }, 403);
        const buf = await req.arrayBuffer();
        if (buf.byteLength > MAX_THUMB_BYTES) return json({ error: "thumbnail too large" }, 413);
        const svg = decoder.decode(buf);
        const bad = svgRejection(svg);
        if (bad) return json({ error: "unsafe svg" }, 400);
        await this.exclusive(() => this.store.setKv("thumb", svg));
        return json({ ok: true });
      }
      if (req.method === "GET") {
        const svg = this.store.getKv("thumb");
        if (svg === null) return json({ error: "not found" }, 404);
        return new Response(svg, {
          status: 200,
          headers: {
            "content-type": "image/svg+xml",
            "cache-control": "no-store",
            "content-security-policy": THUMB_CSP,
          },
        });
      }
      return json({ error: "method not allowed" }, 405);
    }

    if (path === "/api/board/history" && req.method === "GET") {
      return json({ snapshots: this.store.listSnapshots() });
    }

    if (path.startsWith("/api/board/history/") && req.method === "GET") {
      const rawId = path.slice("/api/board/history/".length);
      if (!/^\d+$/.test(rawId)) return json({ error: "bad snapshot id" }, 400);
      const row = this.store.getSnapshot(Number(rawId));
      if (!row) return json({ error: "not found" }, 404);
      let elements: El[] = [];
      try {
        const payload = await gunzipSnapshot(row.gz as ArrayBuffer | Uint8Array);
        elements = payload.elements;
      } catch {
        return json({ error: "could not read snapshot" }, 500);
      }
      return json({ id: row.id, at: row.at, by: row.by, count: row.count, elements });
    }

    if (path === "/api/board/restore" && req.method === "POST") {
      if (actor.level !== "edit") return json({ error: "read-only" }, 403);
      let body: Record<string, unknown>;
      try {
        const parsed = await req.json();
        body = parsed && typeof parsed === "object" && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : {};
      } catch {
        return json({ error: "bad json" }, 400);
      }
      const rawId = body.snapshotId ?? body.id ?? body.snapshot ?? url.searchParams.get("id");
      const snapshotId = typeof rawId === "number" ? rawId : Number(rawId);
      if (!Number.isInteger(snapshotId) || snapshotId <= 0) {
        return json({ error: "missing snapshot" }, 400);
      }
      const requestedBy = finiteString(body.by);
      const by =
        actor.name !== "Guest" || !requestedBy
          ? actor.name
          : publicName(requestedBy, actor.who, actor.guest);
      const now = Date.now();
      const result = await this.exclusive(() => this.restoreSnapshot(snapshotId, by, now));
      if (!result) return json({ error: "not found" }, 404);
      return json({ ok: true, seq: result.seq, undoSnapshotId: result.undoSnapshotId, snapshotId: result.snapshotId, by: result.by });
    }

    return json({ error: "not found" }, 404);
  }

  // --------------------------------------------------------- websocket events

  async webSocketMessage(ws: WebSocket, raw: string | ArrayBuffer): Promise<void> {
    await this.ready();
    let msg: Incoming;
    try {
      const text = typeof raw === "string" ? raw : decoder.decode(raw);
      msg = JSON.parse(text) as Incoming;
    } catch {
      return;
    }
    if (!msg || typeof msg !== "object") return;

    const att = this.attachment(ws);
    const v2 = this.isV2(ws);
    const level: Level = att.level === "edit" ? "edit" : "view";
    const peer = att.peer;
    const peerId = peer?.id || crypto.randomUUID();
    const peerName = peer?.name || publicName("", att.who, level === "view");

    if (msg.type === "ping") {
      this.send(ws, { type: "pong" });
      return;
    }

    if (msg.type === "save") {
      if (v2) return;
      if (level === "view") {
        this.send(ws, { type: "error", error: "read-only" });
        return;
      }
      const parsed = parseV1Save(msg);
      if (!parsed) {
        this.send(ws, { type: "error", error: "invalid-patch" });
        return;
      }
      const now = Date.now();
      let rev = "";
      await this.exclusive(async () => {
        const result = await this.commitV1(parsed, peerName, now, peer?.id);
        rev = result.rev;
      });
      this.send(ws, { type: "saved", rev });
      return;
    }

    if (msg.type === "patch") {
      if (!v2 || !peer) return;
      await this.handleV2Patch(ws, att, peer, msg);
      return;
    }

    if (msg.type === "cursor") {
      if (!v2 || !peer) return;
      const cursor = parseCursor(msg);
      if (!cursor) return;
      if (!this.limiter.allow(peerId, Date.now())) return;
      this.broadcastV2(
        {
          type: "cursor",
          id: peerId,
          x: cursor.x,
          y: cursor.y,
          tool: cursor.tool,
          ...(cursor.sel ? { sel: cursor.sel } : {}),
        } satisfies S2C,
        ws,
      );
      return;
    }

    if (msg.type === "idle") {
      if (!v2 || !peer) return;
      this.broadcastV2({ type: "idle", id: peerId } satisfies S2C, ws);
      return;
    }
  }

  private leave(ws: WebSocket): void {
    const att = this.attachment(ws);
    const peer = att.peer;
    if (!peer) return;
    this.limiter.remove(peer.id);
    if (this.closedPeers.has(peer.id)) return;
    this.closedPeers.add(peer.id);
    this.broadcastV2({ type: "peer-leave", id: peer.id } satisfies S2C, ws);
  }

  async webSocketClose(ws: WebSocket, code?: number, reason?: string): Promise<void> {
    await this.ready().catch(() => undefined);
    this.leave(ws);
    try {
      ws.close(code, reason);
    } catch {
      // already closed
    }
  }

  async webSocketError(ws: WebSocket, _err?: unknown): Promise<void> {
    await this.ready().catch(() => undefined);
    this.leave(ws);
    try {
      ws.close(1011, "socket error");
    } catch {
      // already closed
    }
  }
}
