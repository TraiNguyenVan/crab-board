import { sceneOrder } from "../../shared/protocol";
/**
 * Pure state machine for the v2 board protocol (shared/protocol.ts).
 *
 * It owns no socket, timers or DOM. `v2-client.ts` wires it to a WebSocket and
 * timers; tests drive it directly or through the client with a mock socket.
 *
 * Rules that matter:
 *  - only local elements whose version/versionNonce differs from what the
 *    server is known to have go into a `patch` (deletions are `isDeleted: true`);
 *  - pending local edits survive disconnects and are merged with `init` on
 *    reconnect (a local element only stays pending if it beats the server copy
 *    with the same `incomingWins` rule the room uses);
 *  - the server acks every valid patch, even when no element won the merge, so
 *    an `ack` always settles the oldest in-flight batch in send order;
 *  - a rejected patch (`error: "invalid-patch"`) settles the matching
 *    in-flight batch without acking it. Optional `invalidIds` marks only those
 *    element versions rejected and resends valid siblings; optional `split:true`
 *    re-sends the batch in smaller frames with a shrinking, bounded budget.
 *    Without metadata the oldest batch is kept pending locally and not retried
 *    automatically until the user changes it;
 *  - incoming `patch` frames only contain winners; stale local pending copies
 *    lose to them, newer local copies stay pending;
 *  - viewers (`view`/`level: "view"`) never send patches, cursors or files;
 *  - files are uploaded when a local file is not known to the server and
 *    fetched when an incoming shape references a file we do not have yet.
 */
import type { ConnStatus } from "../types";
import type {
  C2S,
  CursorTool,
  El,
  FileData,
  Files,
  Peer,
  S2C,
} from "../../shared/protocol";
import { incomingWins } from "../../shared/protocol";

export const PATCH_DEBOUNCE_MS = 120;
/** Outgoing cursor rate: at most 20 per second (the room caps at 25). */
export const CURSOR_MIN_INTERVAL_MS = 50;

/** Mirrors the room's patch limits so oversized edits are chunked before sending. */
const SERVER_MAX_PATCH_ELEMENTS = 2000;
const SERVER_MAX_PATCH_BYTES = 2 * 1024 * 1024;
const SERVER_MAX_ELEMENT_BYTES = 128 * 1024;
const SERVER_MAX_ELEMENT_ID_BYTES = 256;
const MAX_VERSION = 0x7fffffff;
/** Keep one split flush bounded; any remainder is scheduled for the next tick. */
const MAX_FRAMES_PER_FLUSH = 16;

const textEncoder = new TextEncoder();

export interface V2State {
  status: ConnStatus;
  lastSavedAt: number | null;
  readonly: boolean;
  gone: boolean;
}

export type V2Action =
  | {
      type: "init";
      elements: El[];
      appState: Record<string, unknown>;
      /** True only for the first init of this page (apply app state / fit once). */
      initial: boolean;
      fitToContent: boolean;
      you: Peer;
      peers: Peer[];
    }
  | { type: "apply-patch"; elements: El[] }
  | { type: "peer-join"; peer: Peer }
  | { type: "peer-leave"; id: string }
  | { type: "cursor"; id: string; x: number; y: number; tool: CursorTool; sel?: string[] }
  | { type: "idle"; id: string }
  | { type: "restored"; seq: number; snapshotId: number; by: string }
  | { type: "fetch-files"; ids: string[] }
  | { type: "upload-files"; files: FileData[] }
  | { type: "schedule-patch"; delay: number }
  | { type: "cancel-patch" }
  | { type: "gone" }
  | { type: "fallback" };

export interface V2Result {
  actions: V2Action[];
  status: ConnStatus;
  lastSavedAt: number | null;
  readonly: boolean;
  gone: boolean;
}

export interface V2EngineOptions {
  /** cfg.view or cfg.level === "view". */
  view: boolean;
  now?: () => number;
}

interface Version {
  version: number;
  versionNonce: number;
}

interface InFlightEntry extends Version {
  id: string;
}

interface InFlightBatch {
  entries: InFlightEntry[];
  /** Serialized bytes of the elements array (including [] and commas). */
  bytes: number;
  /** Per-entry local validation guess, used to disambiguate repeated ids. */
  invalid: boolean[];
}

export interface V2DebugState {
  status: ConnStatus;
  connected: boolean;
  synced: boolean;
  initialized: boolean;
  readonly: boolean;
  gone: boolean;
  pending: string[];
  inFlight: Array<Array<{ id: string; version: number; versionNonce: number }>>;
  sent: Record<string, { version: number; versionNonce: number }>;
  knownFiles: string[];
  availableFiles: string[];
  requestedUploads: string[];
  requestedFetches: string[];
}

function sameVersion(a: Version, b: Version): boolean {
  return a.version === b.version && a.versionNonce === b.versionNonce;
}

function versionOf(el: El): Version {
  return { version: el.version, versionNonce: el.versionNonce };
}

function copyElements(elements: unknown): El[] {
  return Array.isArray(elements) ? (elements.slice() as El[]) : [];
}

function copyFiles(files: unknown): Files {
  return files && typeof files === "object" ? ({ ...(files as Files) } as Files) : {};
}

function isObject(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object";
}

function utf8Bytes(text: string): number {
  return textEncoder.encode(text).length;
}

function serializedElement(raw: unknown): { bytes: number; invalid: boolean } {
  let text: string | undefined;
  try {
    text = JSON.stringify(raw);
  } catch {
    return { bytes: Number.POSITIVE_INFINITY, invalid: true };
  }
  const bytes = text === undefined ? 4 : utf8Bytes(text);
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return { bytes, invalid: true };
  }
  const obj = raw as Record<string, unknown>;
  const validVersion = (v: unknown): boolean =>
    typeof v === "number" && Number.isSafeInteger(v) && v >= 0 && v <= MAX_VERSION;
  const invalid =
    typeof obj.id !== "string" ||
    !obj.id ||
    utf8Bytes(obj.id) > SERVER_MAX_ELEMENT_ID_BYTES ||
    !validVersion(obj.version) ||
    !validVersion(obj.versionNonce) ||
    (obj.isDeleted !== undefined && typeof obj.isDeleted !== "boolean") ||
    bytes > SERVER_MAX_ELEMENT_BYTES ||
    !Number.isFinite(bytes);
  return { bytes, invalid };
}

export function nonDeletedElements(elements: readonly El[]): El[] {
  return elements.filter((el) => !el.isDeleted);
}

/** Ids of files referenced by shapes (including tombstones, so undo can show them). */
export function referencedFileIds(elements: readonly El[]): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const el of elements) {
    if (!el || typeof el.id !== "string") continue;
    const fileId = (el as { fileId?: unknown }).fileId;
    if (typeof fileId === "string" && fileId && !seen.has(fileId)) {
      seen.add(fileId);
      out.push(fileId);
    }
  }
  return out;
}

/**
 * Apply winning pending local elements over a server `init` element list,
 * restoring stacking order after applying local-only winners.
 */
export function mergeInitElements(server: readonly El[], winners: readonly El[]): El[] {
  const byId = new Map<string, El>();
  const order: string[] = [];
  for (const el of server) {
    if (!byId.has(el.id)) order.push(el.id);
    byId.set(el.id, el);
  }
  for (const el of winners) {
    if (!byId.has(el.id)) order.push(el.id);
    byId.set(el.id, el);
  }
  return sceneOrder(order.map((id) => byId.get(id)!));
}

/**
 * Structural check for a v2 init. A v1 room ignores `?v=2` and replies with
 * `{ type: "init", level, rev, elements, files, appState }` (no `v`); the
 * client then falls back to the v1 sync adapter.
 */
export function isV2Init(msg: unknown): msg is Extract<S2C, { type: "init" }> {
  return isObject(msg) && msg.type === "init" && msg.v === 2;
}

/**
 * Leading-edge throttle for outgoing cursor updates: accepts at most one
 * update per `intervalMs` (50 ms = 20/s).
 */
export class CursorThrottle {
  private last = Number.NEGATIVE_INFINITY;

  constructor(
    private readonly intervalMs: number = CURSOR_MIN_INTERVAL_MS,
    private readonly now: () => number = () => Date.now(),
  ) {}

  /** Returns true if an update may be sent now; records the time when it does. */
  take(): boolean {
    const t = this.now();
    if (t - this.last < this.intervalMs) return false;
    this.last = t;
    return true;
  }

  reset(): void {
    this.last = Number.NEGATIVE_INFINITY;
  }
}

export class V2Engine {
  private readonly view: boolean;
  private readonly now: () => number;

  private connected = false;
  /** True only after the init of the current socket connection. */
  private synced = false;
  private initialized = false;
  private everInitialized = false;
  private gone = false;
  private readonlyState: boolean;
  private status: ConnStatus;
  private lastSavedAt: number | null = null;
  private seq = 0;
  private you: Peer | null = null;

  /** Last version of each element the server is known to hold. */
  private readonly sent = new Map<string, Version>();
  /** Local elements changed since the server confirmed their version. */
  private readonly pending = new Map<string, El>();
  /** Batches of patches sent on this connection, oldest first. */
  private inFlight: InFlightBatch[] = [];
  /** `id:version:versionNonce` keys of rejected pending elements (no auto retry). */
  private readonly rejected = new Set<string>();
  /** Adaptive split budget; only ever shrinks so a split loop stays bounded. */
  private maxBatchElements = SERVER_MAX_PATCH_ELEMENTS;
  private maxBatchBytes = SERVER_MAX_PATCH_BYTES;

  /** Latest files map handed to Excalidraw's onChange. */
  private localFiles: Files = {};
  /** File ids the server told us it stores (init) or accepted (upload). */
  private readonly knownFiles = new Set<string>();
  /** File ids present locally or fetched since the page opened. */
  private readonly availableFiles = new Set<string>();
  private readonly requestedUploads = new Set<string>();
  private readonly requestedFetches = new Set<string>();

  constructor(options: V2EngineOptions) {
    this.view = !!options.view;
    this.readonlyState = this.view;
    this.now = options.now || (() => Date.now());
    this.status = this.view ? "readonly" : "connecting";
  }

  getState(): V2State & { initialized: boolean; connected: boolean; synced: boolean; seq: number } {
    return {
      status: this.status,
      lastSavedAt: this.lastSavedAt,
      readonly: this.readonlyState,
      gone: this.gone,
      initialized: this.initialized,
      connected: this.connected,
      synced: this.synced,
      seq: this.seq,
    };
  }

  debugState(): V2DebugState {
    return {
      status: this.status,
      connected: this.connected,
      synced: this.synced,
      initialized: this.initialized,
      readonly: this.readonlyState,
      gone: this.gone,
      pending: [...this.pending.keys()],
      inFlight: this.inFlight.map((batch) => batch.entries.map((e) => ({ ...e }))),
      sent: Object.fromEntries([...this.sent.entries()].map(([id, v]) => [id, { ...v }])),
      knownFiles: [...this.knownFiles],
      availableFiles: [...this.availableFiles],
      requestedUploads: [...this.requestedUploads],
      requestedFetches: [...this.requestedFetches],
    };
  }

  private result(actions: V2Action[] = []): V2Result {
    return {
      actions,
      status: this.status,
      lastSavedAt: this.lastSavedAt,
      readonly: this.readonlyState,
      gone: this.gone,
    };
  }

  private hasPending(): boolean {
    return this.pending.size > 0;
  }

  private versionKey(id: string, ver: Version): string {
    return `${id}:${ver.version}:${ver.versionNonce}`;
  }

  private elementKey(el: El): string {
    return this.versionKey(el.id, versionOf(el));
  }

  /** Drop rejected markers whose pending element was saved, superseded or removed. */
  private pruneRejected(): void {
    const live = new Set<string>();
    for (const el of this.pending.values()) live.add(this.elementKey(el));
    for (const key of this.rejected) {
      if (!live.has(key)) this.rejected.delete(key);
    }
  }

  private hasSendablePending(): boolean {
    for (const el of this.pending.values()) {
      if (!this.rejected.has(this.elementKey(el))) return true;
    }
    return false;
  }

  private hasRejectedPending(): boolean {
    for (const el of this.pending.values()) {
      if (this.rejected.has(this.elementKey(el))) return true;
    }
    return false;
  }

  private inFlightKeys(): Set<string> {
    const keys = new Set<string>();
    for (const batch of this.inFlight) {
      for (const entry of batch.entries) {
        keys.add(this.versionKey(entry.id, entry));
      }
    }
    return keys;
  }

  /** True when some valid pending version is neither rejected nor in flight. */
  private hasUnsentSendablePending(): boolean {
    const keys = this.inFlightKeys();
    for (const [id, el] of this.pending) {
      const key = this.versionKey(id, versionOf(el));
      if (!this.rejected.has(key) && !keys.has(key)) return true;
    }
    return false;
  }

  private findBatchForInvalidIds(invalidIds: ReadonlySet<string>): number {
    const matches = (batch: InFlightBatch): boolean =>
      batch.entries.some((entry) => invalidIds.has(entry.id));
    // The room serialises invalid-patch replies with acks, so the oldest
    // in-flight batch is normally the rejected one.
    if (this.inFlight.length && matches(this.inFlight[0])) return 0;
    let fallback = -1;
    let invalidFallback = -1;
    for (let i = 1; i < this.inFlight.length; i++) {
      const batch = this.inFlight[i];
      if (!matches(batch)) continue;
      fallback = i;
      for (let j = 0; j < batch.entries.length; j++) {
        const entry = batch.entries[j];
        if (invalidIds.has(entry.id) && batch.invalid[j]) {
          invalidFallback = i;
          break;
        }
      }
      if (invalidFallback !== -1) return invalidFallback;
    }
    return fallback;
  }

  private findBatchForSplit(): number {
    // Split errors share the ordered reply queue with acks.
    return this.inFlight.length ? 0 : -1;
  }

  /** Halve the frame budget for the rejected batch, never below one element. */
  private reduceSplitBudget(batch: InFlightBatch): boolean {
    if (batch.entries.length <= 1) return false;
    const nextElements = Math.max(1, Math.floor(batch.entries.length / 2));
    this.maxBatchElements = Math.min(this.maxBatchElements, nextElements);
    if (batch.bytes > this.maxBatchBytes) {
      this.maxBatchBytes = Math.min(
        this.maxBatchBytes,
        Math.max(1, Math.floor(batch.bytes / 2)),
      );
    }
    return true;
  }

  private idleStatus(): ConnStatus {
    if (this.readonlyState) return "readonly";
    if (!this.connected) return "offline";
    return "live";
  }

  /* ------------------------------------------------------------ connection */

  /** Socket opened (or re-opened). Patches wait until the new init arrives. */
  onOpen(): V2Result {
    if (this.gone) return this.result();
    this.connected = true;
    this.synced = false;
    this.inFlight = [];
    if (this.readonlyState) this.status = "readonly";
    else if (!this.initialized) this.status = "connecting";
    else if (this.hasRejectedPending() && !this.hasSendablePending()) this.status = "error";
    else if (this.hasPending()) this.status = "saving";
    else this.status = "live";
    return this.result([{ type: "cancel-patch" }]);
  }

  /** Socket closed. Pending local edits stay pending for the next init merge. */
  onClose(code: number): V2Result {
    this.connected = false;
    this.synced = false;
    this.inFlight = [];
    if (code === 4404) {
      this.gone = true;
      this.status = "error";
      return this.result([{ type: "cancel-patch" }, { type: "gone" }]);
    }
    this.status = "offline";
    return this.result([{ type: "cancel-patch" }]);
  }

  /** Browser went offline while the socket might still look open. */
  markOffline(): V2Result {
    this.connected = false;
    this.synced = false;
    this.inFlight = [];
    this.status = "offline";
    return this.result([{ type: "cancel-patch" }]);
  }

  /* ------------------------------------------------------------ local edits */

  /** Called from Excalidraw's onChange. */
  localChange(elementsRaw: unknown, filesRaw: unknown): V2Result {
    if (this.gone) return this.result();
    if (this.readonlyState) return this.result();

    const elements = copyElements(elementsRaw);
    this.localFiles = { ...this.localFiles, ...copyFiles(filesRaw) };
    for (const id of Object.keys(this.localFiles)) this.availableFiles.add(id);

    let changed = false;
    for (const el of elements) {
      if (!el || typeof el.id !== "string") continue;
      const ver = versionOf(el);
      const pending = this.pending.get(el.id);
      if (pending) {
        if (sameVersion(pending, ver)) continue;
        // Ignore a stale onChange snapshot that is older than what is pending.
        if (!incomingWins(pending, el)) continue;
      } else {
        const sent = this.sent.get(el.id);
        if (sent && sameVersion(sent, ver)) continue;
      }
      this.pending.set(el.id, el);
      changed = true;
    }
    if (changed) this.pruneRejected();

    const actions: V2Action[] = [];
    const uploads = this.collectUploads(elements);
    if (uploads.length) actions.push({ type: "upload-files", files: uploads });

    if (!changed) return this.result(actions);

    if (this.hasPending()) {
      if (!this.connected) {
        this.status = "offline";
        actions.push({ type: "cancel-patch" });
      } else if (!this.synced) {
        // Waiting for the init of this connection; init will merge and queue.
        this.status = this.readonlyState ? "readonly" : "saving";
        actions.push({ type: "cancel-patch" });
      } else if (this.readonlyState) {
        this.status = "readonly";
        actions.push({ type: "cancel-patch" });
      } else if (this.hasRejectedPending() && !this.hasSendablePending()) {
        this.status = "error";
        actions.push({ type: "cancel-patch" });
      } else {
        this.status = "saving";
        actions.push({ type: "schedule-patch", delay: PATCH_DEBOUNCE_MS });
      }
    } else {
      this.status = this.idleStatus();
      actions.push({ type: "cancel-patch" });
    }
    return this.result(actions);
  }

  /** Send changed elements not already in flight, splitting oversized frames. */
  flush(send: (msg: C2S) => boolean): V2Result {
    if (this.gone) return this.result();
    const actions: V2Action[] = [{ type: "cancel-patch" }];
    if (!this.connected || !this.synced || !this.initialized || this.readonlyState) {
      return this.result(actions);
    }
    if (!this.hasPending()) {
      return this.result(actions);
    }

    const inFlight = this.inFlightKeys();
    const candidates: Array<{
      el: El;
      entry: InFlightEntry;
      bytes: number;
      invalid: boolean;
    }> = [];
    for (const [id, el] of this.pending) {
      const ver = versionOf(el);
      const key = this.versionKey(id, ver);
      // Never resend a version the server already rejected; a newer local
      // edit gets a new key and is sent normally.
      if (this.rejected.has(key)) continue;
      if (inFlight.has(key)) continue;
      const sized = serializedElement(el);
      candidates.push({
        el,
        entry: { id, ...ver },
        bytes: sized.bytes,
        invalid: sized.invalid,
      });
    }
    if (!candidates.length) {
      if (this.hasRejectedPending() && !this.hasSendablePending()) this.status = "error";
      return this.result(actions);
    }

    let sentAny = false;
    let frames = 0;
    let index = 0;
    while (index < candidates.length && frames < MAX_FRAMES_PER_FLUSH) {
      const elements: El[] = [];
      const entries: InFlightEntry[] = [];
      const invalid: boolean[] = [];
      let bytes = 2; // JSON array brackets
      while (index < candidates.length) {
        const next = candidates[index];
        if (
          elements.length > 0 &&
          (elements.length >= this.maxBatchElements ||
            bytes + 1 + next.bytes > this.maxBatchBytes)
        ) {
          break;
        }
        bytes = elements.length === 0 ? 2 + next.bytes : bytes + 1 + next.bytes;
        elements.push(next.el);
        entries.push(next.entry);
        invalid.push(next.invalid);
        index++;
      }
      if (!elements.length) break;
      let sent = false;
      try {
        sent = send({ type: "patch", elements });
      } catch {
        sent = false;
      }
      if (!sent) break;
      this.inFlight.push({ entries, bytes, invalid });
      sentAny = true;
      frames++;
    }

    if (sentAny) {
      this.status = this.readonlyState ? "readonly" : "saving";
      if (this.hasUnsentSendablePending()) {
        actions.push({ type: "schedule-patch", delay: PATCH_DEBOUNCE_MS });
      }
    } else if (this.hasRejectedPending() && !this.hasSendablePending()) {
      this.status = "error";
    }
    return this.result(actions);
  }

  private collectUploads(elements: readonly El[]): FileData[] {
    if (!this.initialized || this.readonlyState) return [];
    const out: FileData[] = [];
    for (const [id, file] of Object.entries(this.localFiles)) {
      if (this.knownFiles.has(id) || this.requestedUploads.has(id)) continue;
      if (!file || typeof file.dataURL !== "string" || typeof file.mimeType !== "string") continue;
      this.requestedUploads.add(id);
      out.push({
        id: file.id || id,
        mimeType: file.mimeType,
        dataURL: file.dataURL,
        created: typeof file.created === "number" ? file.created : Date.now(),
      });
    }
    return out;
  }

  /* ------------------------------------------------------------ server msgs */

  onMessage(raw: unknown): V2Result {
    if (this.gone) return this.result();
    if (!isObject(raw) || typeof raw.type !== "string") return this.result();
    const msg = raw as { type: string; [key: string]: unknown };

    switch (msg.type) {
      case "init":
        if (!isV2Init(msg)) return this.result([{ type: "fallback" }]);
        return this.applyInit(msg);
      case "patch":
        return this.applyPatch(msg as unknown as Extract<S2C, { type: "patch" }>);
      case "ack":
        return this.applyAck(msg as unknown as Extract<S2C, { type: "ack" }>);
      case "peer-join": {
        const peer = msg.peer as Peer | undefined;
        if (!peer || typeof peer.id !== "string") return this.result();
        return this.result([{ type: "peer-join", peer }]);
      }
      case "peer-leave": {
        const id = msg.id;
        if (typeof id !== "string") return this.result();
        return this.result([{ type: "peer-leave", id }]);
      }
      case "cursor": {
        const { id, x, y, tool, sel } = msg as unknown as Extract<S2C, { type: "cursor" }>;
        if (typeof id !== "string" || typeof x !== "number" || typeof y !== "number") return this.result();
        if (!Number.isFinite(x) || !Number.isFinite(y)) return this.result();
        const safeTool: CursorTool = tool === "laser" ? "laser" : "pointer";
        const action: V2Action = {
          type: "cursor",
          id,
          x,
          y,
          tool: safeTool,
          ...(Array.isArray(sel) ? { sel: sel.filter((s): s is string => typeof s === "string") } : {}),
        };
        return this.result([action]);
      }
      case "idle":
        return typeof msg.id === "string" ? this.result([{ type: "idle", id: msg.id }]) : this.result();
      case "restored": {
        const seq = typeof msg.seq === "number" ? msg.seq : this.seq;
        const snapshotId = typeof msg.snapshotId === "number" ? msg.snapshotId : 0;
        const by = typeof msg.by === "string" ? msg.by : "";
        this.seq = Math.max(this.seq, seq);
        return this.result([{ type: "restored", seq, snapshotId, by }]);
      }
      case "deleted":
        this.gone = true;
        this.status = "error";
        return this.result([{ type: "cancel-patch" }, { type: "gone" }]);
      case "error": {
        const error = typeof msg.error === "string" ? msg.error : "error";
        return this.applyError(error, { invalidIds: msg.invalidIds, split: msg.split });
      }
      case "pong":
      default:
        return this.result();
    }
  }

  private recordServerVersion(id: string, ver: Version): void {
    // Never downgrade the last confirmed server version: a late ack for an
    // older in-flight batch may arrive after a newer remote patch won.
    const known = this.sent.get(id);
    if (!known || incomingWins(known, ver)) {
      this.sent.set(id, { version: ver.version, versionNonce: ver.versionNonce });
    }
  }

  private applyInit(msg: Extract<S2C, { type: "init" }>): V2Result {
    const incoming = copyElements(msg.elements);
    this.connected = true;
    this.synced = true;
    this.inFlight = [];
    const wasInitialized = this.everInitialized;
    this.everInitialized = true;
    this.initialized = true;
    this.seq = typeof msg.seq === "number" ? msg.seq : this.seq;
    if (msg.level === "view" || this.view) this.readonlyState = true;
    this.you = msg.you || null;
    const peers = Array.isArray(msg.peers)
      ? msg.peers.filter((p): p is Peer => !!p && typeof p.id === "string")
      : [];

    const actions: V2Action[] = [];
    const serverById = new Map<string, El>();
    this.sent.clear();
    for (const el of incoming) {
      if (!el || typeof el.id !== "string") continue;
      serverById.set(el.id, el);
      this.sent.set(el.id, versionOf(el));
    }

    // Files already loaded locally stay available across reconnects.
    this.knownFiles.clear();
    for (const id of Array.isArray(msg.fileIds) ? msg.fileIds : []) {
      if (typeof id === "string" && id) this.knownFiles.add(id);
    }
    this.requestedUploads.clear();
    this.requestedFetches.clear();

    if (this.readonlyState) {
      this.pending.clear();
      this.rejected.clear();
    } else {
      for (const [id, el] of [...this.pending.entries()]) {
        const serverEl = serverById.get(id);
        if (serverEl && !incomingWins(serverEl, el)) this.pending.delete(id);
      }
      this.pruneRejected();
    }

    const pendingWinners = this.readonlyState ? [] : [...this.pending.values()];
    const elements = mergeInitElements(incoming, pendingWinners);
    const appState = isObject(msg.appState) ? msg.appState : {};
    const fitToContent = !wasInitialized && nonDeletedElements(elements).length > 0;

    actions.push({
      type: "init",
      elements,
      appState,
      initial: !wasInitialized,
      fitToContent,
      you: this.you || { id: "", name: "", color: "#6965db", level: msg.level, guest: true },
      peers,
    });

    const fileActions = this.collectFileActions(elements);
    actions.push(...fileActions);

    if (this.readonlyState) {
      this.status = "readonly";
      actions.push({ type: "cancel-patch" });
    } else if (this.hasRejectedPending() && !this.hasSendablePending()) {
      this.status = "error";
      actions.push({ type: "cancel-patch" });
    } else if (this.hasPending()) {
      this.status = "saving";
      actions.push({ type: "schedule-patch", delay: PATCH_DEBOUNCE_MS });
    } else {
      this.status = "live";
      actions.push({ type: "cancel-patch" });
    }
    return this.result(actions);
  }

  private applyPatch(msg: Extract<S2C, { type: "patch" }>): V2Result {
    const elements = copyElements(msg.elements);
    if (typeof msg.seq === "number") this.seq = Math.max(this.seq, msg.seq);
    const fromSelf = typeof msg.from === "string" && !!this.you && msg.from === this.you.id;
    const actions: V2Action[] = [];

    for (const el of elements) {
      if (!el || typeof el.id !== "string") continue;
      const ver = versionOf(el);
      const localPending = this.pending.get(el.id);
      if (localPending) {
        // Remote is stored; drop pending if it does not beat the stored copy
        // (equal version/nonce means it is already stored — e.g. our echo).
        if (!incomingWins(el, localPending)) this.pending.delete(el.id);
      }
      this.recordServerVersion(el.id, ver);
    }
    this.pruneRejected();

    if (elements.length) actions.push({ type: "apply-patch", elements });

    const missing = this.missingFilesFor(elements);
    if (missing.length) {
      for (const id of missing) this.requestedFetches.add(id);
      actions.push({ type: "fetch-files", ids: missing });
    }

    if (this.readonlyState) {
      this.status = "readonly";
      if (this.hasPending()) actions.push({ type: "cancel-patch" });
    } else if (this.hasRejectedPending() && !this.hasSendablePending()) {
      // Do not resend rejected elements just because a remote patch arrived.
      this.status = "error";
      actions.push({ type: "cancel-patch" });
    } else if (this.hasPending()) {
      this.status = "saving";
      if (this.connected && this.synced) actions.push({ type: "schedule-patch", delay: PATCH_DEBOUNCE_MS });
    } else {
      // Our own echo does not clear the "Saved" confirmation or an earlier
      // "Saving…" that is still waiting for its ack.
      if (!fromSelf) this.status = this.connected ? "live" : this.status;
      actions.push({ type: "cancel-patch" });
    }
    return this.result(actions);
  }

  private applyAck(msg: Extract<S2C, { type: "ack" }>): V2Result {
    if (typeof msg.seq === "number") this.seq = Math.max(this.seq, msg.seq);
    const actions: V2Action[] = [];
    const batch = this.inFlight.shift();
    if (batch) {
      for (const entry of batch.entries) {
        const pendingEl = this.pending.get(entry.id);
        if (pendingEl && sameVersion(pendingEl, entry)) {
          this.pending.delete(entry.id);
        }
        // The server accepted the patch: this version is what it stores,
        // unless a newer remote patch already reached us.
        this.recordServerVersion(entry.id, entry);
      }
    }
    this.pruneRejected();
    this.lastSavedAt = this.now();

    if (this.readonlyState) {
      this.status = "readonly";
      actions.push({ type: "cancel-patch" });
    } else if (this.hasRejectedPending() && !this.hasSendablePending()) {
      // Something is still unsaved: never show "Saved" while a rejected
      // local edit remains pending.
      this.status = "error";
      actions.push({ type: "cancel-patch" });
    } else if (this.hasPending()) {
      this.status = "saving";
      if (this.connected && this.synced) actions.push({ type: "schedule-patch", delay: PATCH_DEBOUNCE_MS });
    } else {
      this.status = "saved";
      actions.push({ type: "cancel-patch" });
    }
    return this.result(actions);
  }

  private applyError(
    error: string,
    msg: { invalidIds?: unknown; split?: unknown } = {},
  ): V2Result {
    if (error === "read-only") {
      this.readonlyState = true;
      this.status = "readonly";
      this.inFlight = [];
      this.pending.clear();
      this.rejected.clear();
      return this.result([{ type: "cancel-patch" }]);
    }
    if (error === "invalid-patch") {
      const invalidIds = new Set<string>();
      if (Array.isArray(msg.invalidIds)) {
        for (const id of msg.invalidIds) {
          if (typeof id === "string" && id) invalidIds.add(id);
        }
      }
      const hasInvalidIds = invalidIds.size > 0;
      const wantsSplit = msg.split === true;
      let generic = false;
      let batchIndex = -1;
      if (hasInvalidIds) {
        batchIndex = this.findBatchForInvalidIds(invalidIds);
        if (batchIndex === -1) {
          generic = true;
          batchIndex = this.inFlight.length ? 0 : -1;
        }
      } else if (wantsSplit) {
        batchIndex = this.findBatchForSplit();
      } else {
        generic = true;
        batchIndex = this.inFlight.length ? 0 : -1;
      }

      // An invalid-patch without a matching in-flight frame cannot be tied to
      // a specific element. Treat the current pending versions as rejected so
      // a stale or malformed reply cannot start an automatic retry loop.
      if (batchIndex === -1) generic = true;

      const batch = batchIndex >= 0 ? this.inFlight.splice(batchIndex, 1)[0] : undefined;
      if (batch) {
        if (generic) {
          // No metadata: safe legacy fallback. Keep every element pending but
          // stop retrying these exact versions automatically.
          for (const entry of batch.entries) {
            this.rejected.add(this.versionKey(entry.id, entry));
          }
        } else {
          if (hasInvalidIds) {
            // Only the versions named by the server are unusable. Valid
            // siblings stay pending, become sendable again, and are resent.
            for (const entry of batch.entries) {
              if (invalidIds.has(entry.id)) {
                this.rejected.add(this.versionKey(entry.id, entry));
              }
            }
          }
          if (wantsSplit) {
            if (!this.reduceSplitBudget(batch) && !hasInvalidIds) {
              // A single element cannot be split further; reject it instead of
              // looping on the same rejected frame forever.
              for (const entry of batch.entries) {
                this.rejected.add(this.versionKey(entry.id, entry));
              }
            }
          }
        }
      } else if (generic) {
        for (const [id, el] of this.pending) {
          this.rejected.add(this.versionKey(id, versionOf(el)));
        }
      }
      this.pruneRejected();

      const canResend =
        this.connected &&
        this.synced &&
        !this.readonlyState &&
        this.hasUnsentSendablePending();
      if (generic || this.hasRejectedPending()) this.status = "error";
      else if (this.hasPending() && this.connected && this.synced) this.status = "saving";
      else this.status = "error";

      if (canResend) {
        return this.result([{ type: "schedule-patch", delay: PATCH_DEBOUNCE_MS }]);
      }
      return this.result([{ type: "cancel-patch" }]);
    }
    this.status = "error";
    return this.result();
  }

  /* ------------------------------------------------------------ file state */

  private missingFilesFor(elements: readonly El[]): string[] {
    const out: string[] = [];
    for (const id of referencedFileIds(elements)) {
      if (this.availableFiles.has(id) || this.requestedFetches.has(id)) continue;
      out.push(id);
    }
    return out;
  }

  private collectFileActions(elements: readonly El[]): V2Action[] {
    const actions: V2Action[] = [];
    if (this.readonlyState) {
      const missing = this.missingFilesFor(elements);
      if (missing.length) {
        for (const id of missing) this.requestedFetches.add(id);
        actions.push({ type: "fetch-files", ids: missing });
      }
      return actions;
    }

    const uploads: FileData[] = [];
    for (const [id, file] of Object.entries(this.localFiles)) {
      if (this.knownFiles.has(id) || this.requestedUploads.has(id)) continue;
      if (!file || typeof file.dataURL !== "string" || typeof file.mimeType !== "string") continue;
      this.requestedUploads.add(id);
      uploads.push({
        id: file.id || id,
        mimeType: file.mimeType,
        dataURL: file.dataURL,
        created: typeof file.created === "number" ? file.created : this.now(),
      });
    }
    if (uploads.length) actions.push({ type: "upload-files", files: uploads });

    const missing = this.missingFilesFor(elements);
    if (missing.length) {
      for (const id of missing) this.requestedFetches.add(id);
      actions.push({ type: "fetch-files", ids: missing });
    }
    return actions;
  }

  markFilesUploaded(ids: readonly string[]): void {
    for (const id of ids) {
      this.knownFiles.add(id);
      this.availableFiles.add(id);
      this.requestedUploads.delete(id);
    }
  }

  /** Give up retrying a file the server refused permanently (e.g. 413). */
  markFilesUnavailable(ids: readonly string[]): void {
    for (const id of ids) {
      this.knownFiles.add(id);
      this.requestedUploads.delete(id);
    }
  }

  markFilesFailed(ids: readonly string[]): void {
    for (const id of ids) {
      this.requestedUploads.delete(id);
      this.requestedFetches.delete(id);
    }
  }

  markFileFetched(id: string, ok: boolean): void {
    this.requestedFetches.delete(id);
    if (ok) this.availableFiles.add(id);
  }

  /* ------------------------------------------------------------ diagnostics */

  getYou(): Peer | null {
    return this.you;
  }
}
