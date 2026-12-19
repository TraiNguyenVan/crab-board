/**
 * SQLite-backed room storage.
 *
 * Schema:
 *   el   (id, version, nonce, deleted, at, json)
 *        compacted tombstones keep id/version/nonce/deleted with json NULL and at 0
 *   file (id, mime, created, data)          -- stored JSON body in data BLOB
 *   snap (id, at, by, count, gz)
 *   kv   (k, v)                              -- seq, rev, appState, thumb, lastSnapAt, migrated, ...
 *
 * Compacted tombstones are permanent: compaction clears the payload and
 * timestamp but never deletes the row, so a stale replay still loses the merge
 * and a restore can bump above the last deleted version. The table therefore
 * keeps one row per element id the board has ever seen.
 *
 * The legacy KV `doc` value is imported once and left in place for one release
 * so a rollback can still read it.
 */
import type { El, Files, FileData } from "../../shared/protocol";
import type { SceneDoc } from "../types";
import { incomingWins, sceneOrder } from "../../shared/protocol";
import { legacyFileBody, type StoredFileBody } from "./files";
import { mergePatch, normalizeEl, type StoredVersion } from "./merge";
import type { SnapshotPayload } from "./history";

const encoder = new TextEncoder();
const decoder = new TextDecoder();

function bytesToArrayBuffer(bytes: Uint8Array): ArrayBuffer {
  return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
}

function blobToBytes(value: unknown): Uint8Array {
  if (value instanceof ArrayBuffer) return new Uint8Array(value);
  if (ArrayBuffer.isView(value)) {
    const view = value as ArrayBufferView;
    return new Uint8Array(view.buffer, view.byteOffset, view.byteLength);
  }
  if (typeof value === "string") return encoder.encode(value);
  if (Array.isArray(value)) return new Uint8Array(value as number[]);
  return new Uint8Array();
}

function blobToText(value: unknown): string {
  return decoder.decode(blobToBytes(value));
}

function rowText(value: unknown, fallback = ""): string {
  return typeof value === "string" ? value : value == null ? fallback : String(value);
}

function rowNumber(value: unknown, fallback = 0): number {
  const n = typeof value === "number" ? value : Number(value);
  return Number.isFinite(n) ? n : fallback;
}

/** Deep JSON equality (key order is irrelevant); used for no-op file saves. */
export function sameJson(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (!a || !b || typeof a !== "object" || typeof b !== "object") return false;
  if (Array.isArray(a) !== Array.isArray(b)) return false;
  if (Array.isArray(a)) {
    const other = b as unknown[];
    if (a.length !== other.length) return false;
    return a.every((value, i) => sameJson(value, other[i]));
  }
  const left = a as Record<string, unknown>;
  const right = b as Record<string, unknown>;
  const keys = Object.keys(left);
  if (keys.length !== Object.keys(right).length) return false;
  for (const key of keys) {
    if (!(key in right) || !sameJson(left[key], right[key])) return false;
  }
  return true;
}

export interface ElementRow {
  id: string;
  version: number;
  nonce: number;
  deleted: number;
  at: number;
  json: string;
}

export interface FileRow {
  id: string;
  mime: string;
  created: number;
  data: ArrayBuffer | string | number | null;
}

export interface SnapshotMeta {
  id: number;
  at: number;
  by: string;
  count: number;
}

export interface SnapshotRow extends SnapshotMeta {
  gz: ArrayBuffer | string | number | null;
}

export class RoomStore {
  private readonly ctx: DurableObjectState;
  private schemaReady = false;

  static readonly VERSION_LOOKUP_CHUNK = 100;

  constructor(ctx: DurableObjectState) {
    this.ctx = ctx;
  }

  private sql() {
    return this.ctx.storage.sql;
  }

  initSchema(): void {
    if (this.schemaReady) return;
    const sql = this.sql();
    sql.exec(
      "CREATE TABLE IF NOT EXISTS el (id TEXT PRIMARY KEY, version INT, nonce INT, deleted INT, at INT, json TEXT)",
    );
    sql.exec(
      "CREATE TABLE IF NOT EXISTS file (id TEXT PRIMARY KEY, mime TEXT, created INT, data BLOB)",
    );
    sql.exec(
      "CREATE TABLE IF NOT EXISTS snap (id INTEGER PRIMARY KEY, at INT, by TEXT, count INT, gz BLOB)",
    );
    sql.exec("CREATE TABLE IF NOT EXISTS kv (k TEXT PRIMARY KEY, v TEXT)");
    this.schemaReady = true;
  }

  /**
   * Import a legacy KV `doc` once. The legacy doc is intentionally retained.
   * Idempotent and safe to call after a restart: the transaction is all-or-
   * nothing and never overwrites newer rows already in SQL.
   */
  async importLegacyIfNeeded(): Promise<void> {
    this.initSchema();
    if (this.getKv("migrated") === "1") return;
    const doc = await this.ctx.storage.get<SceneDoc>("doc");
    if (!doc || typeof doc !== "object") return;

    this.ctx.storage.transactionSync(() => {
      if (this.getKv("migrated") === "1") return;
      const now = Date.now();

      const existing = this.getStoredVersions();
      const legacyElements: unknown[] = Array.isArray(doc.elements) ? doc.elements : [];
      for (const raw of legacyElements) {
        const el = normalizeEl(raw);
        if (!el) continue;
        const current = existing.get(el.id);
        if (!incomingWins(current, el)) continue;
        this.putElement(el, typeof el.updated === "number" && Number.isFinite(el.updated) ? el.updated : now);
        existing.set(el.id, { version: el.version, versionNonce: el.versionNonce });
      }

      const legacyFiles = doc.files && typeof doc.files === "object" ? (doc.files as Record<string, unknown>) : {};
      for (const [key, raw] of Object.entries(legacyFiles)) {
        const body = legacyFileBody(raw, key);
        if (!body) continue;
        const id = typeof body.id === "string" && body.id ? body.id : key;
        this.insertFileIfAbsent(id, body);
      }

      if (this.getKv("appState") === null && doc.appState && typeof doc.appState === "object") {
        this.setKv("appState", JSON.stringify(doc.appState));
      }
      if (this.getKv("rev") === null && typeof doc.rev === "string" && doc.rev) {
        this.setKv("rev", doc.rev);
      }
      this.setKv("migrated", "1");
    });
  }

  transactionSync<T>(fn: () => T): T {
    return this.ctx.storage.transactionSync(fn);
  }

  // ------------------------------------------------------------------ kv

  getKv(k: string): string | null {
    const rows = this.sql().exec<{ v: string | null }>("SELECT v FROM kv WHERE k = ?", k).toArray();
    if (!rows.length) return null;
    const v = rows[0]!.v;
    return v == null ? null : String(v);
  }

  setKv(k: string, v: string): void {
    this.sql().exec(
      "INSERT INTO kv (k, v) VALUES (?, ?) ON CONFLICT(k) DO UPDATE SET v = excluded.v",
      k,
      String(v),
    );
  }

  deleteKv(k: string): void {
    this.sql().exec("DELETE FROM kv WHERE k = ?", k);
  }

  getSeq(): number {
    return Math.max(0, Math.trunc(rowNumber(this.getKv("seq"), 0)));
  }

  nextSeq(): number {
    const next = this.getSeq() + 1;
    this.setKv("seq", String(next));
    return next;
  }

  getRev(): string {
    return this.getKv("rev") || "0";
  }

  setRev(rev: string): void {
    this.setKv("rev", rev);
  }

  getAppState(): Record<string, unknown> {
    const raw = this.getKv("appState");
    if (!raw) return {};
    try {
      const parsed = JSON.parse(raw) as unknown;
      return parsed && typeof parsed === "object" && !Array.isArray(parsed)
        ? (parsed as Record<string, unknown>)
        : {};
    } catch {
      return {};
    }
  }

  setAppState(appState: unknown): void {
    if (!appState || typeof appState !== "object" || Array.isArray(appState)) return;
    this.setKv("appState", JSON.stringify(appState));
  }

  // ------------------------------------------------------------- elements

  private rowToElement(row: { json: string | null }): El | null {
    try {
      const parsed = JSON.parse(rowText(row.json, "null")) as unknown;
      return normalizeEl(parsed);
    } catch {
      return null;
    }
  }

  getElements(): El[] {
    const rows = this.sql().exec<{ json: string | null }>("SELECT json FROM el ORDER BY rowid").toArray();
    const out: El[] = [];
    for (const row of rows) {
      const el = this.rowToElement(row);
      if (el) out.push(el);
    }
    return sceneOrder(out);
  }

  getElementRows(): ElementRow[] {
    const rows = this
      .sql()
      .exec<{ id: string; version: number | null; nonce: number | null; deleted: number | null; at: number | null; json: string | null }>(
        "SELECT id, version, nonce, deleted, at, json FROM el ORDER BY rowid",
      )
      .toArray();
    return rows.map((r) => ({
      id: rowText(r.id),
      version: rowNumber(r.version),
      nonce: rowNumber(r.nonce),
      deleted: rowNumber(r.deleted),
      at: rowNumber(r.at),
      json: rowText(r.json),
    }));
  }

  getStoredVersions(): Map<string, StoredVersion> {
    const rows = this
      .sql()
      .exec<{ id: string; version: number | null; nonce: number | null }>("SELECT id, version, nonce FROM el")
      .toArray();
    const map = new Map<string, StoredVersion>();
    for (const r of rows) {
      map.set(rowText(r.id), { version: rowNumber(r.version), versionNonce: rowNumber(r.nonce) });
    }
    return map;
  }

  /**
   * Version metadata for only the ids a patch mentions, looked up in chunks of
   * 100 bound parameters. Includes compacted deleted rows (json IS NULL).
   */
  getStoredVersionsFor(ids: readonly string[]): Map<string, StoredVersion> {
    const unique = [...new Set(ids.filter((id) => typeof id === "string" && id))];
    const map = new Map<string, StoredVersion>();
    for (let i = 0; i < unique.length; i += RoomStore.VERSION_LOOKUP_CHUNK) {
      const chunk = unique.slice(i, i + RoomStore.VERSION_LOOKUP_CHUNK);
      const placeholders = chunk.map(() => "?").join(", ");
      const rows = this
        .sql()
        .exec<{ id: string; version: number | null; nonce: number | null }>(
          `SELECT id, version, nonce FROM el WHERE id IN (${placeholders})`,
          ...chunk,
        )
        .toArray();
      for (const r of rows) {
        map.set(rowText(r.id), { version: rowNumber(r.version), versionNonce: rowNumber(r.nonce) });
      }
    }
    return map;
  }

  /**
   * Raw JSON for stored element payloads named by the caller, queried in the
   * same bounded chunks as version metadata. Compacted tombstones have no
   * payload and therefore cannot prove that an incoming legacy record is
   * unchanged.
   */
  getStoredElementJsonFor(ids: readonly string[]): Map<string, string> {
    const unique = [...new Set(ids.filter((id) => typeof id === "string" && id))];
    const map = new Map<string, string>();
    for (let i = 0; i < unique.length; i += RoomStore.VERSION_LOOKUP_CHUNK) {
      const chunk = unique.slice(i, i + RoomStore.VERSION_LOOKUP_CHUNK);
      const placeholders = chunk.map(() => "?").join(", ");
      const rows = this
        .sql()
        .exec<{ id: string; json: string | null }>(
          `SELECT id, json FROM el WHERE id IN (${placeholders}) AND json IS NOT NULL`,
          ...chunk,
        )
        .toArray();
      for (const row of rows) {
        if (typeof row.json === "string") map.set(rowText(row.id), row.json);
      }
    }
    return map;
  }

  putElement(el: El, at: number): void {
    const normalized = normalizeEl(el);
    if (!normalized) return;
    this.sql().exec(
      `INSERT INTO el (id, version, nonce, deleted, at, json) VALUES (?, ?, ?, ?, ?, ?)
       ON CONFLICT(id) DO UPDATE SET
         version = excluded.version,
         nonce = excluded.nonce,
         deleted = excluded.deleted,
         at = excluded.at,
         json = excluded.json`,
      normalized.id,
      normalized.version,
      normalized.versionNonce,
      normalized.isDeleted ? 1 : 0,
      at,
      JSON.stringify(normalized),
    );
  }

  writeWinners(winners: readonly El[], at: number): void {
    for (const el of winners) this.putElement(el, at);
  }

  /**
   * Compact deleted rows older than the cutoff: drop their JSON payload and
   * timestamp but keep id/version/nonce so stale replays still lose the merge
   * and a restore bumps above the last deleted version.
   *
   * Compaction is permanent by design: rows are never deleted afterwards, so
   * `el` keeps one row per element id the board has ever seen.
   */
  compactTombstonesOlderThan(cutoff: number): number {
    const before = this.sql()
      .exec<{ n: number }>(
        "SELECT COUNT(*) AS n FROM el WHERE deleted = 1 AND at < ? AND json IS NOT NULL",
        cutoff,
      )
      .toArray();
    this.sql().exec(
      "UPDATE el SET json = NULL, at = 0 WHERE deleted = 1 AND at < ? AND json IS NOT NULL",
      cutoff,
    );
    return rowNumber(before[0]?.n, 0);
  }

  // ---------------------------------------------------------------- files

  private parseStoredFile(id: string, mime: string, created: number, data: unknown): StoredFileBody | null {
    const text = blobToText(data);
    if (text) {
      try {
        const parsed = JSON.parse(text) as unknown;
        if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
          return { ...(parsed as Record<string, unknown>), mimeType: (parsed as Record<string, unknown>).mimeType as string ?? mime, dataURL: (parsed as Record<string, unknown>).dataURL as string ?? "", created: rowNumber((parsed as Record<string, unknown>).created, created) };
        }
      } catch {
        // fall through to a minimal reconstructed object
      }
    }
    return { mimeType: mime, dataURL: "", created };
  }

  private writeFileRow(id: string, body: StoredFileBody): void {
    const mime = String(body.mimeType || "application/octet-stream");
    const created = rowNumber(body.created, 0);
    const data = bytesToArrayBuffer(encoder.encode(JSON.stringify(body)));
    this.sql().exec(
      `INSERT INTO file (id, mime, created, data) VALUES (?, ?, ?, ?)
       ON CONFLICT(id) DO UPDATE SET mime = excluded.mime, created = excluded.created, data = excluded.data`,
      id,
      mime,
      created,
      data,
    );
  }

  private insertFileIfAbsent(id: string, body: StoredFileBody): void {
    const mime = String(body.mimeType || "application/octet-stream");
    const created = rowNumber(body.created, 0);
    const data = bytesToArrayBuffer(encoder.encode(JSON.stringify(body)));
    this.sql().exec(
      "INSERT OR IGNORE INTO file (id, mime, created, data) VALUES (?, ?, ?, ?)",
      id,
      mime,
      created,
      data,
    );
  }

  putFile(id: string, body: StoredFileBody): void {
    this.writeFileRow(id, body);
  }

  /**
   * Store a v1 save's file only when its content actually differs, so a legacy
   * client that resends every file on each save does not look like a change.
   * The row id is the identity; any other field is compared.
   */
  putFileIfChanged(id: string, body: StoredFileBody): boolean {
    const existing = this.getFile(id);
    if (existing) {
      const left: Record<string, unknown> = { ...existing };
      const right: Record<string, unknown> = { ...body };
      delete left.id;
      delete right.id;
      if (sameJson(left, right)) return false;
    }
    this.writeFileRow(id, body);
    return true;
  }

  getFile(id: string): StoredFileBody | null {
    const rows = this
      .sql()
      .exec<{ id: string; mime: string | null; created: number | null; data: ArrayBuffer | string | number | null }>(
        "SELECT id, mime, created, data FROM file WHERE id = ?",
        id,
      )
      .toArray();
    const row = rows[0];
    if (!row) return null;
    return this.parseStoredFile(rowText(row.id), rowText(row.mime, "application/octet-stream"), rowNumber(row.created), row.data);
  }

  getFileIds(): string[] {
    return this.sql()
      .exec<{ id: string }>("SELECT id FROM file ORDER BY rowid")
      .toArray()
      .map((r) => rowText(r.id));
  }

  getFiles(): Files {
    const rows = this
      .sql()
      .exec<{ id: string; mime: string | null; created: number | null; data: ArrayBuffer | string | number | null }>(
        "SELECT id, mime, created, data FROM file ORDER BY rowid",
      )
      .toArray();
    const files: Files = {};
    for (const row of rows) {
      const id = rowText(row.id);
      const body = this.parseStoredFile(id, rowText(row.mime, "application/octet-stream"), rowNumber(row.created), row.data);
      if (!body) continue;
      const file = { id, ...body } as unknown as FileData;
      files[id] = file;
    }
    return files;
  }

  // ------------------------------------------------------------ snapshots

  listSnapshots(): SnapshotMeta[] {
    return this.sql()
      .exec<{ id: number; at: number | null; by: string | null; count: number | null }>(
        "SELECT id, at, by, count FROM snap ORDER BY id DESC",
      )
      .toArray()
      .map((r) => ({
        id: rowNumber(r.id),
        at: rowNumber(r.at),
        by: rowText(r.by, "Guest"),
        count: rowNumber(r.count),
      }));
  }

  getSnapshot(id: number): SnapshotRow | null {
    const rows = this
      .sql()
      .exec<{ id: number; at: number | null; by: string | null; count: number | null; gz: ArrayBuffer | string | number | null }>(
        "SELECT id, at, by, count, gz FROM snap WHERE id = ?",
        id,
      )
      .toArray();
    const row = rows[0];
    if (!row) return null;
    return {
      id: rowNumber(row.id),
      at: rowNumber(row.at),
      by: rowText(row.by, "Guest"),
      count: rowNumber(row.count),
      gz: row.gz,
    };
  }

  insertSnapshot(at: number, by: string, count: number, gz: Uint8Array): number {
    const data = bytesToArrayBuffer(gz);
    this.sql().exec(
      "INSERT INTO snap (at, by, count, gz) VALUES (?, ?, ?, ?)",
      at,
      by || "Guest",
      count,
      data,
    );
    const rows = this.sql().exec<{ id: number }>("SELECT last_insert_rowid() AS id").toArray();
    return rowNumber(rows[0]?.id, 0);
  }

  trimSnapshots(limit: number): void {
    this.sql().exec(
      "DELETE FROM snap WHERE id NOT IN (SELECT id FROM snap ORDER BY id DESC LIMIT ?)",
      limit,
    );
  }

  // --------------------------------------------------------------- wipe

  clearAll(): void {
    this.sql().exec("DELETE FROM el");
    this.sql().exec("DELETE FROM file");
    this.sql().exec("DELETE FROM snap");
    this.sql().exec("DELETE FROM kv");
  }

  // ---------------------------------------------------- merge convenience

  mergeInto(incoming: readonly unknown[]): El[] {
    const stored = this.getStoredVersions();
    return mergePatch(stored, incoming);
  }

  snapshotPayload(): SnapshotPayload {
    return { elements: this.getElements() };
  }
}
