/**
 * Pure state machine for the v1 board protocol.
 *
 * The room stores one whole drawing per board and broadcasts a `scene` to
 * every socket after each save (including the socket that sent it). This
 * module decides, without touching the DOM or WebSocket, when a local change
 * should be sent, which incoming scenes are our own echoes, and how to merge a
 * remote scene with edits that are still pending locally so neither side loses
 * work. `legacySync.ts` wires it to Excalidraw, timers and the WebSocket.
 */
import type { ConnStatus } from "../types";
import type { El, Files, Level, V1ClientMsg, V1ServerMsg } from "../../shared/protocol";
import { incomingWins } from "../../shared/protocol";

export const SAVE_DEBOUNCE_MS = 600;
export const RECONNECT_BASE_MS = 500;
export const MAX_RECONNECT_DELAY_MS = 10_000;
/** Automatic retries of a rejected v1 scene, allowed only on reconnect. */
export const MAX_REJECTED_RETRIES = 1;

/** Non-deleted elements in scene order, exactly what the v1 room stores. */
export function nonDeleted(elements: readonly El[]): El[] {
  return elements.filter((el) => !el.isDeleted);
}

/**
 * Signature of the visible scene. Mirrors the signature the old bundle used
 * (`id:version:versionNonce` joined by `|`) so echo detection is deterministic.
 */
export function sceneSignature(elements: readonly El[]): string {
  const parts: string[] = [];
  for (const el of elements) {
    if (el.isDeleted) continue;
    parts.push(`${el.id}:${el.version}:${el.versionNonce}`);
  }
  return parts.join("|");
}

/**
 * Merge local elements over incoming remote elements using the same
 * version/versionNonce tie-break as Excalidraw's reconcileElements. Local-only
 * elements (including local deletions kept as tombstones) are preserved and
 * remote-only elements are appended in remote order.
 */
export function mergeElements(local: readonly El[], remote: readonly El[]): El[] {
  const byId = new Map<string, El>();
  const order: string[] = [];
  for (const el of local) {
    if (!byId.has(el.id)) order.push(el.id);
    byId.set(el.id, el);
  }
  for (const el of remote) {
    const current = byId.get(el.id);
    if (!current) {
      byId.set(el.id, el);
      order.push(el.id);
    } else if (incomingWins(current, el)) {
      byId.set(el.id, el);
    }
  }
  return order.map((id) => byId.get(id)!);
}

/** 0.5s, 1s, 2s, 4s, 8s, then 10s forever. */
export function reconnectDelay(attempt: number): number {
  const n = Number.isFinite(attempt) ? Math.max(0, Math.floor(attempt)) : 0;
  return Math.min(RECONNECT_BASE_MS * 2 ** Math.min(n, 10), MAX_RECONNECT_DELAY_MS);
}

export interface ApplyScene {
  elements: El[];
  files: Files;
  /** Signature the adapter should treat as "already applied" so onChange does not save it back. */
  sig: string;
  /** True for init messages: apply server appState and optionally fit the viewport. */
  initial: boolean;
  appState?: Record<string, unknown>;
  fitToContent: boolean;
}

export type SyncAction =
  | { type: "apply-scene"; scene: ApplyScene }
  | { type: "schedule-save"; delay: number }
  | { type: "cancel-save" }
  | { type: "gone" };

export interface SyncResult {
  actions: SyncAction[];
  status: ConnStatus;
  lastSavedAt: number | null;
  readonly: boolean;
  gone: boolean;
}

export interface SyncEngineOptions {
  /** cfg.view or cfg.level === "view" from the boot config. */
  view: boolean;
  now?: () => number;
}

function copyElements(elements: unknown): El[] {
  return Array.isArray(elements) ? (elements.slice() as El[]) : [];
}

function copyFiles(files: unknown): Files {
  return files && typeof files === "object" ? ({ ...(files as Files) } as Files) : {};
}

export class SyncEngine {
  private readonly view: boolean;
  private readonly now: () => number;
  private connected = false;
  private initialized = false;
  private everInitialized = false;
  private gone = false;
  private readonlyState: boolean;
  private status: ConnStatus;
  private lastSavedAt: number | null = null;

  /** Signature of the latest state confirmed to be on the server. */
  private serverSig = "";
  /** Signature of what the local canvas currently shows. */
  private localSig = "";
  private inFlight: string[] = [];
  /** True while the current unsynced local scene was rejected by the server. */
  private pendingRejected = false;
  /** Bounded automatic retries used for the current rejected scene. */
  private rejectedRetries = 0;

  private localAll: El[] = [];
  private localFiles: Files = {};

  constructor(options: SyncEngineOptions) {
    this.view = !!options.view;
    this.readonlyState = this.view;
    this.now = options.now || (() => Date.now());
    this.status = this.view ? "readonly" : "connecting";
  }

  getState(): { status: ConnStatus; lastSavedAt: number | null; readonly: boolean; gone: boolean } {
    return {
      status: this.status,
      lastSavedAt: this.lastSavedAt,
      readonly: this.readonlyState,
      gone: this.gone,
    };
  }

  /** Test/diagnostic snapshot of internal pending state. */
  debugState(): { serverSig: string; localSig: string; inFlight: string[]; initialized: boolean; connected: boolean } {
    return {
      serverSig: this.serverSig,
      localSig: this.localSig,
      inFlight: [...this.inFlight],
      initialized: this.initialized,
      connected: this.connected,
    };
  }

  private result(actions: SyncAction[] = []): SyncResult {
    return {
      actions,
      status: this.status,
      lastSavedAt: this.lastSavedAt,
      readonly: this.readonlyState,
      gone: this.gone,
    };
  }

  private hasUnsynced(): boolean {
    return this.localSig !== this.serverSig;
  }

  private isRejectedPending(): boolean {
    return this.pendingRejected && this.hasUnsynced();
  }

  private clearRejection(): void {
    this.pendingRejected = false;
    this.rejectedRetries = 0;
  }

  private needsSend(): boolean {
    return this.hasUnsynced() && !this.isRejectedPending() && !this.inFlight.includes(this.localSig);
  }

  private scheduleIfNeeded(actions: SyncAction[]): void {
    if (this.needsSend() && this.connected && !this.readonlyState) {
      actions.push({ type: "schedule-save", delay: SAVE_DEBOUNCE_MS });
    } else {
      actions.push({ type: "cancel-save" });
    }
  }

  private setStatusForLocalOrRemote(): void {
    if (this.readonlyState) this.status = "readonly";
    else if (!this.connected) this.status = "offline";
    else if (!this.initialized) this.status = this.status === "offline" ? "connecting" : this.status;
    else if (this.hasUnsynced()) this.status = "saving";
    else this.status = "live";
  }

  /** Socket opened (or re-opened). Waits for init before sending anything. */
  onOpen(): SyncResult {
    if (this.gone) return this.result();
    this.connected = true;
    if (this.readonlyState) this.status = "readonly";
    else if (!this.initialized) this.status = "connecting";
    else this.status = this.hasUnsynced() ? "saving" : this.initialized ? "live" : "connecting";
    return this.result();
  }

  /** Socket closed. Any unconfirmed saves stay pending and will be merged on init. */
  onClose(code: number): SyncResult {
    this.connected = false;
    this.inFlight = [];
    if (code === 4404) {
      this.gone = true;
      this.status = "error";
      return this.result([{ type: "cancel-save" }, { type: "gone" }]);
    }
    this.status = "offline";
    return this.result([{ type: "cancel-save" }]);
  }

  /** Browser went offline while the socket may still be open; no protocol change. */
  markOffline(): SyncResult {
    this.status = "offline";
    return this.result([{ type: "cancel-save" }]);
  }

  /** Local Excalidraw scene changed (selection-only changes have the same signature). */
  localChange(elements: readonly El[], files: Files): SyncResult {
    if (this.readonlyState || this.gone) return this.result();
    const nextAll = copyElements(elements);
    const nextSig = sceneSignature(nextAll);
    if (nextSig === this.localSig) return this.result();

    this.localAll = nextAll;
    this.localFiles = copyFiles(files);
    this.localSig = nextSig;
    // A new local snapshot is worth sending even if an older one was rejected.
    this.clearRejection();
    const actions: SyncAction[] = [];

    if (!this.hasUnsynced()) {
      actions.push({ type: "cancel-save" });
      if (!this.connected) this.status = "offline";
      else if (this.readonlyState) this.status = "readonly";
      else if (this.initialized) this.status = "live";
      else this.status = this.view ? "readonly" : "connecting";
      return this.result(actions);
    }

    if (!this.connected) {
      this.status = "offline";
      actions.push({ type: "cancel-save" });
    } else if (!this.initialized) {
      // Wait for init so we can merge with whatever the server has.
      actions.push({ type: "cancel-save" });
    } else if (this.isRejectedPending()) {
      this.status = "error";
      actions.push({ type: "cancel-save" });
    } else {
      this.status = "saving";
      this.scheduleIfNeeded(actions);
    }
    return this.result(actions);
  }

  /**
   * Build and send a save if there is unsent local work. `send` returns true
   * when the adapter handed the message to an open socket.
   */
  flush(send: (msg: V1ClientMsg) => boolean): SyncResult {
    if (this.gone) return this.result();
    const actions: SyncAction[] = [{ type: "cancel-save" }];
    if (!this.connected || !this.initialized || this.readonlyState) return this.result(actions);
    if (!this.hasUnsynced()) {
      if (this.status === "saving") this.status = "live";
      return this.result(actions);
    }
    if (this.isRejectedPending()) {
      this.status = "error";
      return this.result(actions);
    }
    if (this.inFlight.includes(this.localSig)) return this.result(actions);
    const msg: V1ClientMsg = {
      type: "save",
      elements: nonDeleted(this.localAll),
      files: this.localFiles,
    };
    if (send(msg)) {
      this.inFlight.push(this.localSig);
      this.status = "saving";
    }
    return this.result(actions);
  }

  onMessage(msg: V1ServerMsg): SyncResult {
    if (this.gone) return this.result();
    switch (msg?.type) {
      case "init":
        return this.applyInit(msg);
      case "scene":
        return this.applyScene(msg.elements, msg.files);
      case "saved":
        return this.applySaved();
      case "error":
        return this.applyError(typeof msg.error === "string" ? msg.error : "error");
      case "deleted":
        this.gone = true;
        this.status = "error";
        return this.result([{ type: "cancel-save" }, { type: "gone" }]);
      case "pong":
      default:
        return this.result();
    }
  }

  private applyInit(msg: Extract<V1ServerMsg, { type: "init" }>): SyncResult {
    const incoming = copyElements(msg.elements);
    const files = copyFiles(msg.files);
    const level: Level = msg.level === "view" ? "view" : "edit";
    if (level === "view" || this.view) this.readonlyState = true;

    const incomingSig = sceneSignature(incoming);
    const hadPending = this.hasUnsynced();
    const wasInitialized = this.everInitialized;
    this.everInitialized = true;
    this.initialized = true;
    this.inFlight = [];
    this.serverSig = incomingSig;

    const actions: SyncAction[] = [];
    const fitToContent = !wasInitialized && nonDeleted(incoming).length > 0;
    const appState = msg.appState && typeof msg.appState === "object" ? (msg.appState as Record<string, unknown>) : undefined;

    if (this.readonlyState) {
      this.localAll = incoming;
      this.localFiles = files;
      this.localSig = incomingSig;
      this.clearRejection();
      this.status = "readonly";
      actions.push(
        {
          type: "apply-scene",
          scene: { elements: incoming, files, sig: incomingSig, initial: true, appState, fitToContent },
        },
        { type: "cancel-save" },
      );
      return this.result(actions);
    }

    if (hadPending && this.localSig !== incomingSig) {
      const merged = mergeElements(this.localAll, incoming);
      const mergedFiles = { ...files, ...this.localFiles } as Files;
      const mergedSig = sceneSignature(merged);
      this.localFiles = mergedFiles;
      if (mergedSig !== incomingSig) {
        this.localAll = merged;
        this.localSig = mergedSig;
        actions.push({
          type: "apply-scene",
          scene: { elements: merged, files: mergedFiles, sig: mergedSig, initial: true, appState, fitToContent },
        });
        if (this.isRejectedPending()) {
          if (
            this.rejectedRetries < MAX_REJECTED_RETRIES &&
            this.connected &&
            !this.readonlyState
          ) {
            // Allow one bounded retry of the rejected scene after reconnect.
            // A second rejection leaves pendingRejected true with the budget
            // spent, so future reconnects do not loop automatically.
            this.rejectedRetries += 1;
            this.pendingRejected = false;
            this.status = "saving";
            this.scheduleIfNeeded(actions);
          } else {
            // Keep the rejected local edit on screen, but do not auto-retry it
            // once the bounded reconnect retry budget is spent.
            this.status = "error";
            actions.push({ type: "cancel-save" });
          }
        } else {
          this.status = "saving";
          this.scheduleIfNeeded(actions);
        }
        return this.result(actions);
      }
      // Local work is already represented by the incoming server scene.
      this.localAll = incoming;
      this.localFiles = files;
      this.localSig = incomingSig;
      this.clearRejection();
      this.status = "live";
      actions.push(
        {
          type: "apply-scene",
          scene: { elements: incoming, files, sig: incomingSig, initial: true, appState, fitToContent },
        },
        { type: "cancel-save" },
      );
      return this.result(actions);
    }

    this.localAll = incoming;
    this.localFiles = files;
    this.localSig = incomingSig;
    this.clearRejection();
    this.status = "live";
    actions.push(
      {
        type: "apply-scene",
        scene: { elements: incoming, files, sig: incomingSig, initial: true, appState, fitToContent },
      },
      { type: "cancel-save" },
    );
    return this.result(actions);
  }

  private applyScene(elementsRaw: unknown, filesRaw: unknown): SyncResult {
    if (!this.initialized) return this.result();
    const incoming = copyElements(elementsRaw);
    const files = copyFiles(filesRaw);
    const incomingSig = sceneSignature(incoming);
    const actions: SyncAction[] = [];

    // Echo of one of our own saves: never apply it or save it back.
    const echoIndex = this.inFlight.indexOf(incomingSig);
    if (echoIndex !== -1) {
      this.inFlight.splice(0, echoIndex + 1);
      this.serverSig = incomingSig;
      if (this.localSig === incomingSig) {
        this.clearRejection();
        this.status = this.readonlyState ? "readonly" : this.inFlight.length ? "saving" : "live";
        actions.push({ type: "cancel-save" });
      } else if (this.isRejectedPending()) {
        this.status = "error";
        actions.push({ type: "cancel-save" });
      } else {
        this.status = "saving";
        this.scheduleIfNeeded(actions);
      }
      return this.result(actions);
    }

    // Already acked (saved + broadcast arrive in either order): nothing new.
    if (incomingSig === this.serverSig) {
      if (this.localSig === incomingSig) {
        this.clearRejection();
        this.status = this.readonlyState ? "readonly" : "live";
        actions.push({ type: "cancel-save" });
      } else if (this.isRejectedPending()) {
        this.status = "error";
        actions.push({ type: "cancel-save" });
      } else {
        this.status = this.readonlyState ? "readonly" : "saving";
        this.scheduleIfNeeded(actions);
      }
      return this.result(actions);
    }

    if (this.readonlyState) {
      this.serverSig = incomingSig;
      this.clearRejection();
      if (this.localSig === incomingSig) {
        actions.push({ type: "cancel-save" });
        return this.result(actions);
      }
      this.localAll = incoming;
      this.localFiles = files;
      this.localSig = incomingSig;
      this.inFlight = [];
      this.status = "readonly";
      actions.push(
        {
          type: "apply-scene",
          scene: { elements: incoming, files, sig: incomingSig, initial: false, fitToContent: false },
        },
        { type: "cancel-save" },
      );
      return this.result(actions);
    }

    if (incomingSig === this.localSig) {
      this.serverSig = incomingSig;
      this.inFlight = [];
      this.clearRejection();
      this.localFiles = { ...files, ...this.localFiles } as Files;
      this.status = "live";
      actions.push({ type: "cancel-save" });
      return this.result(actions);
    }

    const hadPending = this.hasUnsynced();
    this.serverSig = incomingSig;

    if (!hadPending) {
      this.localAll = incoming;
      this.localFiles = files;
      this.localSig = incomingSig;
      this.inFlight = [];
      this.clearRejection();
      this.status = "live";
      actions.push({
        type: "apply-scene",
        scene: { elements: incoming, files, sig: incomingSig, initial: false, fitToContent: false },
      });
      return this.result(actions);
    }

    // Local edits are still pending. Reconcile them with the remote scene,
    // apply the union and keep a save queued so both edits reach the room.
    const merged = mergeElements(this.localAll, incoming);
    const mergedFiles = { ...files, ...this.localFiles } as Files;
    const mergedSig = sceneSignature(merged);
    this.localAll = merged;
    this.localFiles = mergedFiles;
    this.localSig = mergedSig;

    if (mergedSig === incomingSig) {
      this.clearRejection();
      this.status = "live";
      actions.push(
        {
          type: "apply-scene",
          scene: { elements: incoming, files, sig: incomingSig, initial: false, fitToContent: false },
        },
        { type: "cancel-save" },
      );
    } else if (this.isRejectedPending()) {
      // A remote scene merged with a rejected local edit must not turn into
      // an automatic retry of the rejected scene.
      this.status = "error";
      actions.push(
        {
          type: "apply-scene",
          scene: { elements: merged, files: mergedFiles, sig: mergedSig, initial: false, fitToContent: false },
        },
        { type: "cancel-save" },
      );
    } else {
      this.status = "saving";
      actions.push({
        type: "apply-scene",
        scene: { elements: merged, files: mergedFiles, sig: mergedSig, initial: false, fitToContent: false },
      });
      this.scheduleIfNeeded(actions);
    }
    return this.result(actions);
  }

  private applySaved(): SyncResult {
    const actions: SyncAction[] = [];
    const acked = this.inFlight.shift();
    if (acked !== undefined) this.serverSig = acked;
    this.lastSavedAt = this.now();
    if (!this.hasUnsynced()) this.clearRejection();
    if (this.readonlyState) {
      this.status = "readonly";
      actions.push({ type: "cancel-save" });
      return this.result(actions);
    }
    if (this.isRejectedPending()) {
      this.status = "error";
      actions.push({ type: "cancel-save" });
    } else if (this.hasUnsynced()) {
      this.status = "saving";
      this.scheduleIfNeeded(actions);
    } else {
      this.status = "saved";
      actions.push({ type: "cancel-save" });
    }
    return this.result(actions);
  }

  private applyError(error: string): SyncResult {
    if (error === "read-only") {
      this.readonlyState = true;
      this.status = "readonly";
      this.inFlight = [];
      this.clearRejection();
      return this.result([{ type: "cancel-save" }]);
    }
    if (error === "invalid-patch") {
      // The server rejected the oldest in-flight save (oversized/invalid).
      // Drop it from the in-flight queue so a later `saved`/`scene` settles
      // the right snapshot, keep the local scene, and do not auto-retry it.
      const rejected = this.inFlight.shift();
      if (rejected !== undefined && rejected === this.localSig) {
        this.pendingRejected = true;
      }
      this.status = "error";
      const actions: SyncAction[] = [];
      if (!this.isRejectedPending() && this.needsSend() && this.connected && !this.readonlyState) {
        actions.push({ type: "schedule-save", delay: SAVE_DEBOUNCE_MS });
      } else {
        actions.push({ type: "cancel-save" });
      }
      return this.result(actions);
    }
    this.status = "error";
    return this.result();
  }
}
