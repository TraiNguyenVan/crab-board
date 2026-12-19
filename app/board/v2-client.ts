/**
 * Socket + timer wrapper around V2Engine.
 *
 * Kept free of DOM globals (`WebSocket`, `window`, `location`) by taking a
 * `createSocket` factory and timer functions, so unit tests can drive it with
 * a mock WebSocket. `sync.ts` supplies the browser defaults.
 */
import type { C2S, CursorTool, El } from "../../shared/protocol";
import { reconnectDelay } from "./sync-core";
import { V2Engine, type V2Result, type V2State } from "./sync-v2";

export const SOCKET_OPEN = 1;
const SOCKET_CONNECTING = 0;
const PING_INTERVAL_MS = 30_000;

export interface SocketLike {
  readyState: number;
  send(data: string): void;
  close(code?: number, reason?: string): void;
  onopen: ((event?: unknown) => void) | null;
  onmessage: ((event: { data: unknown }) => void) | null;
  onclose: ((event: { code?: number; reason?: string }) => void) | null;
  onerror: ((event?: unknown) => void) | null;
}

export type TimerHandle = unknown;
export type SetTimer = (fn: () => void, ms: number) => TimerHandle;
export type ClearTimer = (handle: TimerHandle) => void;

export const defaultSetTimeout: SetTimer = (fn, ms) => globalThis.setTimeout(fn, ms) as unknown;
export const defaultClearTimeout: ClearTimer = (handle) => {
  globalThis.clearTimeout(handle as ReturnType<typeof setTimeout>);
};
export const defaultSetInterval: SetTimer = (fn, ms) => globalThis.setInterval(fn, ms) as unknown;
export const defaultClearInterval: ClearTimer = (handle) => {
  globalThis.clearInterval(handle as ReturnType<typeof setInterval>);
};

export interface V2ClientOptions {
  url: string;
  createSocket: (url: string) => SocketLike;
  now?: () => number;
  setTimeout?: SetTimer;
  clearTimeout?: ClearTimer;
  setInterval?: SetTimer;
  clearInterval?: ClearTimer;
  /** Start offline (e.g. navigator.onLine === false). */
  offline?: boolean;
}

export interface V2ClientHandlers {
  /** Called for every state change; `actions` may include internal timer/gone/fallback items. */
  onUpdate: (result: V2Result, state: V2State) => void;
  /** The server replied with a v1 init: hand over to the v1 adapter. */
  onFallback: () => void;
}

export class V2Client {
  private readonly engine: V2Engine;
  private readonly handlers: V2ClientHandlers;
  private readonly options: V2ClientOptions;
  private readonly createSocket: (url: string) => SocketLike;
  private readonly now: () => number;
  private readonly setTimeoutFn: SetTimer;
  private readonly clearTimeoutFn: ClearTimer;
  private readonly setIntervalFn: SetTimer;
  private readonly clearIntervalFn: ClearTimer;

  private ws: SocketLike | null = null;
  private disposed = false;
  private offline: boolean;
  private attempt = 0;
  private reconnectTimer: TimerHandle | null = null;
  private patchTimer: TimerHandle | null = null;
  private pingTimer: TimerHandle | null = null;

  constructor(
    options: V2ClientOptions,
    handlers: V2ClientHandlers,
    engineOptions: { view: boolean; now?: () => number } = { view: false },
  ) {
    this.options = options;
    this.createSocket = options.createSocket;
    this.now = options.now || (() => Date.now());
    this.setTimeoutFn = options.setTimeout || defaultSetTimeout;
    this.clearTimeoutFn = options.clearTimeout || defaultClearTimeout;
    this.setIntervalFn = options.setInterval || defaultSetInterval;
    this.clearIntervalFn = options.clearInterval || defaultClearInterval;
    this.handlers = handlers;
    this.offline = !!options.offline;
    this.engine = new V2Engine({
      view: engineOptions.view,
      now: this.now,
    });
    if (this.offline) this.publish(this.engine.markOffline());
    else this.connect();
  }

  getState(): V2State & { initialized: boolean; connected: boolean; synced: boolean; seq: number } {
    return this.engine.getState();
  }

  debugState() {
    return this.engine.debugState();
  }

  /** Called from Excalidraw's onChange. */
  localChange(elements: readonly El[], files: unknown): void {
    if (this.disposed) return;
    this.publish(this.engine.localChange(elements, files));
  }

  private canSendPresence(): boolean {
    if (this.disposed || this.offline) return false;
    const state = this.engine.getState();
    if (state.gone || state.readonly || !state.synced) return false;
    const ws = this.ws;
    return !!ws && ws.readyState === SOCKET_OPEN;
  }

  noteCursor(x: number, y: number, tool: CursorTool, sel?: string[]): void {
    const ws = this.ws;
    if (!this.canSendPresence() || !ws) return;
    try {
      ws.send(JSON.stringify({ type: "cursor", x, y, tool, ...(sel && sel.length ? { sel } : {}) }));
    } catch {
      // socket closing; onclose handles reconnect
    }
  }

  noteIdle(): void {
    const ws = this.ws;
    if (!this.canSendPresence() || !ws) return;
    try {
      ws.send(JSON.stringify({ type: "idle" }));
    } catch {
      // ignore
    }
  }

  markFilesUploaded(ids: readonly string[]): void {
    this.engine.markFilesUploaded(ids);
  }

  markFilesUnavailable(ids: readonly string[]): void {
    this.engine.markFilesUnavailable(ids);
  }

  markFilesFailed(ids: readonly string[]): void {
    this.engine.markFilesFailed(ids);
  }

  markFileFetched(id: string, ok: boolean): void {
    this.engine.markFileFetched(id, ok);
  }

  /** Browser went offline: close the socket and keep pending edits for reconnect. */
  goOffline(): void {
    if (this.disposed || this.offline) return;
    this.offline = true;
    this.clearReconnect();
    this.clearPatch();
    this.stopPing();
    this.dropSocket();
    this.publish(this.engine.markOffline());
  }

  /** Browser came back online: reconnect and wait for a fresh init. */
  goOnline(): void {
    if (this.disposed) return;
    this.offline = false;
    if (this.engine.getState().gone) return;
    this.clearReconnect();
    this.attempt = 0;
    if (!this.ws || this.ws.readyState === 2 || this.ws.readyState === 3) this.connect();
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.clearReconnect();
    this.clearPatch();
    this.stopPing();
    this.dropSocket();
  }

  private publish(result: V2Result): void {
    for (const action of result.actions) {
      if (action.type === "schedule-patch") {
        this.schedulePatch(action.delay);
      } else if (action.type === "cancel-patch") {
        this.clearPatch();
      }
    }
    if (!this.disposed) {
      this.handlers.onUpdate(result, {
        status: result.status,
        lastSavedAt: result.lastSavedAt,
        readonly: result.readonly,
        gone: result.gone,
      });
    }
  }

  private connect(): void {
    if (this.disposed || this.offline || this.engine.getState().gone) return;
    if (this.ws && (this.ws.readyState === SOCKET_OPEN || this.ws.readyState === SOCKET_CONNECTING)) return;

    let ws: SocketLike;
    try {
      ws = this.createSocket(this.options.url);
    } catch {
      this.scheduleReconnect();
      return;
    }
    this.ws = ws;

    ws.onopen = () => {
      if (this.disposed || this.ws !== ws) return;
      this.attempt = 0;
      this.startPing();
      this.publish(this.engine.onOpen());
    };

    ws.onmessage = (event) => {
      if (this.disposed || this.ws !== ws) return;
      let msg: unknown;
      try {
        const raw = typeof event.data === "string" ? event.data : String(event.data);
        msg = JSON.parse(raw);
      } catch {
        return;
      }
      const result = this.engine.onMessage(msg);
      if (result.actions.some((a) => a.type === "fallback")) {
        this.stopAll();
        this.handlers.onFallback();
        return;
      }
      this.publish(result);
    };

    ws.onclose = (event) => {
      if (this.ws !== ws) return;
      this.ws = null;
      this.stopPing();
      if (this.disposed) return;
      const result = this.engine.onClose(typeof event?.code === "number" ? event.code : 1006);
      this.publish(result);
      if (!this.engine.getState().gone && !this.offline) this.scheduleReconnect();
    };

    ws.onerror = () => {
      try {
        ws.close();
      } catch {
        // ignore
      }
    };
  }

  private stopAll(): void {
    this.clearReconnect();
    this.clearPatch();
    this.stopPing();
    this.dropSocket();
  }

  private dropSocket(): void {
    const ws = this.ws;
    this.ws = null;
    if (!ws) return;
    ws.onopen = null;
    ws.onmessage = null;
    ws.onclose = null;
    ws.onerror = null;
    try {
      ws.close(1000, "leaving");
    } catch {
      // ignore
    }
  }

  private scheduleReconnect(): void {
    if (this.disposed || this.offline || this.reconnectTimer !== null) return;
    const delay = reconnectDelay(this.attempt);
    this.attempt += 1;
    this.reconnectTimer = this.setTimeoutFn(() => {
      this.reconnectTimer = null;
      this.connect();
    }, delay);
  }

  private clearReconnect(): void {
    if (this.reconnectTimer !== null) {
      this.clearTimeoutFn(this.reconnectTimer);
      this.reconnectTimer = null;
    }
  }

  private schedulePatch(delay: number): void {
    if (this.disposed || this.offline) return;
    this.clearPatch();
    this.patchTimer = this.setTimeoutFn(() => {
      this.patchTimer = null;
      this.flush();
    }, delay);
  }

  private clearPatch(): void {
    if (this.patchTimer !== null) {
      this.clearTimeoutFn(this.patchTimer);
      this.patchTimer = null;
    }
  }

  private flush(): void {
    const ws = this.ws;
    if (this.disposed || this.offline || !ws || ws.readyState !== SOCKET_OPEN) return;
    let failed = false;
    const result = this.engine.flush((msg: C2S) => {
      try {
        ws.send(JSON.stringify(msg));
        return true;
      } catch {
        failed = true;
        return false;
      }
    });
    this.publish(result);
    if (failed) {
      try {
        ws.close();
      } catch {
        // ignore
      }
    }
  }

  private startPing(): void {
    this.stopPing();
    this.pingTimer = this.setIntervalFn(() => {
      const ws = this.ws;
      if (!ws || ws.readyState !== SOCKET_OPEN) return;
      try {
        ws.send(JSON.stringify({ type: "ping" }));
      } catch {
        // ignore
      }
    }, PING_INTERVAL_MS);
  }

  private stopPing(): void {
    if (this.pingTimer !== null) {
      this.clearIntervalFn(this.pingTimer);
      this.pingTimer = null;
    }
  }
}
