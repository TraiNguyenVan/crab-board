/**
 * v1 WebSocket adapter around SyncEngine.
 *
 * Speaks the same protocol as public/app.js and src/room.js:
 *   - connects to /api/ws?board=<id>[&k=<key>]
 *   - sends whole-drawing { type: "save", elements, files } debounced at 600 ms
 *   - applies init/scene, handles saved/error/deleted/pong
 *   - reconnects with 0.5, 1, 2, 4, 8, 10, 10… second backoff
 *   - treats close code 4404 and { type: "deleted" } as a deleted board
 */
import type { BootConfig } from "../../shared/api";
import type { V1ClientMsg, V1ServerMsg } from "../../shared/protocol";
import type { ConnStatus } from "../types";
import { SAVE_DEBOUNCE_MS, SyncEngine, reconnectDelay, type ApplyScene, type SyncAction, type SyncResult } from "./sync-core";

export interface LegacySyncHandlers {
  onStatus: (status: ConnStatus, lastSavedAt: number | null, readonly: boolean) => void;
  onApplyScene: (scene: ApplyScene) => void;
  onGone: () => void;
}

const PING_INTERVAL_MS = 30_000;

export function boardSocketUrl(cfg: Pick<BootConfig, "board" | "key">): string {
  const proto = location.protocol === "https:" ? "wss:" : "ws:";
  const query = `board=${encodeURIComponent(cfg.board)}${cfg.key ? `&k=${encodeURIComponent(cfg.key)}` : ""}`;
  return `${proto}//${location.host}/api/ws?${query}`;
}

export class LegacySync {
  private readonly cfg: BootConfig;
  private readonly handlers: LegacySyncHandlers;
  private readonly engine: SyncEngine;
  private ws: WebSocket | null = null;
  private disposed = false;
  private offline = typeof navigator !== "undefined" && navigator.onLine === false;
  private attempt = 0;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private saveTimer: ReturnType<typeof setTimeout> | null = null;
  private pingTimer: ReturnType<typeof setInterval> | null = null;
  private notifiedGone = false;
  private lastStatus: ConnStatus | null = null;
  private lastSavedAt: number | null = null;
  private lastReadonly: boolean | null = null;

  constructor(cfg: BootConfig, handlers: LegacySyncHandlers) {
    this.cfg = cfg;
    this.handlers = handlers;
    const view = !!cfg.view || cfg.level === "view";
    this.engine = new SyncEngine({ view });
    if (typeof window !== "undefined") {
      window.addEventListener("online", this.handleOnline);
      window.addEventListener("offline", this.handleOffline);
    }
    const initial = this.engine.getState();
    this.notifyStatus(this.offline ? "offline" : initial.status, initial.lastSavedAt, initial.readonly);
    this.connect();
  }

  /**
   * Excalidraw fires onChange for app-state-only updates too. Only notify React
   * when the visible connection state actually changes; otherwise an
   * onChange -> setState -> Excalidraw re-render loop is possible.
   */
  private notifyStatus(status: ConnStatus, lastSavedAt: number | null, readonly: boolean): void {
    if (status === this.lastStatus && lastSavedAt === this.lastSavedAt && readonly === this.lastReadonly) return;
    this.lastStatus = status;
    this.lastSavedAt = lastSavedAt;
    this.lastReadonly = readonly;
    this.handlers.onStatus(status, lastSavedAt, readonly);
  }

  /** Called from Excalidraw's onChange. */
  localChange(elements: Parameters<SyncEngine["localChange"]>[0], files: Parameters<SyncEngine["localChange"]>[1]): void {
    if (this.disposed) return;
    this.publish(this.engine.localChange(elements, files));
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.clearReconnect();
    this.clearSave();
    this.stopPing();
    if (typeof window !== "undefined") {
      window.removeEventListener("online", this.handleOnline);
      window.removeEventListener("offline", this.handleOffline);
    }
    const ws = this.ws;
    this.ws = null;
    if (ws) {
      ws.onopen = null;
      ws.onmessage = null;
      ws.onclose = null;
      ws.onerror = null;
      try {
        ws.close(1000, "leaving");
      } catch {}
    }
  }

  private currentStatus(): ConnStatus {
    if (this.offline) return "offline";
    return this.engine.getState().status;
  }

  private publish(result: SyncResult): void {
    for (const action of result.actions) this.runAction(action);
    this.notifyStatus(this.currentStatus(), result.lastSavedAt, result.readonly);
  }

  private runAction(action: SyncAction): void {
    switch (action.type) {
      case "apply-scene":
        if (!this.disposed) this.handlers.onApplyScene(action.scene);
        break;
      case "schedule-save":
        this.scheduleSave(action.delay);
        break;
      case "cancel-save":
        this.clearSave();
        break;
      case "gone":
        this.handleGone();
        break;
    }
  }

  private connect(): void {
    if (this.disposed || this.engine.getState().gone) return;
    if (this.offline || (typeof navigator !== "undefined" && navigator.onLine === false)) {
      this.offline = true;
      const state = this.engine.getState();
      this.notifyStatus("offline", state.lastSavedAt, state.readonly);
      return;
    }
    if (this.ws && (this.ws.readyState === WebSocket.OPEN || this.ws.readyState === WebSocket.CONNECTING)) return;

    let ws: WebSocket;
    try {
      ws = new WebSocket(boardSocketUrl(this.cfg));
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
      let msg: V1ServerMsg;
      try {
        const raw = typeof event.data === "string" ? event.data : String(event.data);
        msg = JSON.parse(raw) as V1ServerMsg;
      } catch {
        return;
      }
      if (!msg || typeof msg !== "object" || typeof (msg as { type?: unknown }).type !== "string") return;
      this.publish(this.engine.onMessage(msg));
    };

    ws.onclose = (event) => {
      if (this.ws !== ws) return;
      this.ws = null;
      this.stopPing();
      if (this.disposed) return;
      if (this.engine.getState().gone) return;
      const result = this.engine.onClose(event.code);
      this.publish(result);
      if (!this.engine.getState().gone) this.scheduleReconnect();
    };

    ws.onerror = () => {
      try {
        ws.close();
      } catch {}
    };
  }

  private scheduleReconnect(): void {
    if (this.disposed || this.offline || this.reconnectTimer !== null) return;
    const delay = reconnectDelay(this.attempt);
    this.attempt += 1;
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      this.connect();
    }, delay);
  }

  private clearReconnect(): void {
    if (this.reconnectTimer !== null) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
  }

  private scheduleSave(delay: number = SAVE_DEBOUNCE_MS): void {
    if (this.offline || this.disposed) return;
    this.clearSave();
    this.saveTimer = setTimeout(() => {
      this.saveTimer = null;
      this.flushSave();
    }, delay);
  }

  private clearSave(): void {
    if (this.saveTimer !== null) {
      clearTimeout(this.saveTimer);
      this.saveTimer = null;
    }
  }

  private flushSave(): void {
    const ws = this.ws;
    if (this.offline || this.disposed || !ws || ws.readyState !== WebSocket.OPEN) return;
    let failed = false;
    const result = this.engine.flush((msg: V1ClientMsg) => {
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
      } catch {}
    }
  }

  private startPing(): void {
    this.stopPing();
    this.pingTimer = setInterval(() => {
      const ws = this.ws;
      if (!ws || ws.readyState !== WebSocket.OPEN) return;
      try {
        ws.send(JSON.stringify({ type: "ping" }));
      } catch {}
    }, PING_INTERVAL_MS);
  }

  private stopPing(): void {
    if (this.pingTimer !== null) {
      clearInterval(this.pingTimer);
      this.pingTimer = null;
    }
  }

  private handleGone(): void {
    this.clearReconnect();
    this.clearSave();
    this.stopPing();
    const ws = this.ws;
    this.ws = null;
    if (ws) {
      ws.onclose = null;
      try {
        ws.close(4404, "board deleted");
      } catch {}
    }
    if (!this.notifiedGone) {
      this.notifiedGone = true;
      this.handlers.onGone();
    }
  }

  private handleOffline = (): void => {
    this.offline = true;
    this.clearReconnect();
    this.clearSave();
    // Drop the socket while offline; `online` reconnects and merges via init.
    const ws = this.ws;
    if (ws) {
      try {
        ws.close();
      } catch {}
    }
    const state = this.engine.getState();
    this.notifyStatus("offline", state.lastSavedAt, state.readonly);
  };

  private handleOnline = (): void => {
    this.offline = false;
    if (this.disposed || this.engine.getState().gone) return;
    const ws = this.ws;
    if (!ws || ws.readyState === WebSocket.CLOSED || ws.readyState === WebSocket.CLOSING) {
      this.clearReconnect();
      this.attempt = 0;
      this.connect();
    } else {
      const state = this.engine.getState();
      this.notifyStatus(state.status, state.lastSavedAt, state.readonly);
    }
  };
}
