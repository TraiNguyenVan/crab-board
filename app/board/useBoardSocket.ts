import { useCallback, useEffect, useRef, useState, type ComponentProps } from "react";
import { CaptureUpdateAction, Excalidraw, reconcileElements } from "@excalidraw/excalidraw";
import type { BootConfig } from "../../shared/api";
import type { CursorTool, El, Files, Peer } from "../../shared/protocol";
import type { ConnStatus } from "../types";
import { CursorThrottle, type V2Action, type V2State } from "./sync-v2";
import { V2Client, type SocketLike } from "./v2-client";
import { LegacySync, type LegacySyncHandlers } from "./legacySync";
import type { ApplyScene } from "./sync-core";
import { boardSocketUrl, createBrowserSocket } from "./sync";
import { fetchBoardFile, putBoardThumbnail, uploadBoardFile } from "./http";
import { renderThumbnailSvg } from "./thumbnail-export";
import type { RemoteCursor } from "./cursors/types";

type ExcalidrawProps = ComponentProps<typeof Excalidraw>;
export type BoardApi = Parameters<NonNullable<ExcalidrawProps["excalidrawAPI"]>>[0];
type ChangeArgs = Parameters<NonNullable<ExcalidrawProps["onChange"]>>;
export type BoardElements = ChangeArgs[0];
export type BoardFiles = ChangeArgs[2];
type UpdateSceneData = Parameters<BoardApi["updateScene"]>[0];
type PointerPayload = Parameters<NonNullable<ExcalidrawProps["onPointerUpdate"]>>[0];

export interface BoardSocketState {
  status: ConnStatus;
  lastSavedAt: number | null;
  gone: boolean;
  readonly: boolean;
}

export interface RestoredEvent {
  seq: number;
  snapshotId: number;
  by: string;
  at: number;
}

export interface UseBoardSocketResult extends BoardSocketState {
  onChange: (elements: BoardElements, appState: ChangeArgs[1], files: BoardFiles) => void;
  /** Wire to Excalidraw's `onPointerUpdate` (throttled to 20/s, paused while hidden). */
  onPointerUpdate: (payload: PointerPayload) => void;
  /** Stop showing this tab's cursor to peers (pointer left canvas / tab hidden). */
  sendIdle: () => void;
  // ---- v2 presence (empty during v1 fallback) ----
  you: Peer | null;
  peers: Peer[];
  cursors: RemoteCursor[];
  restored: RestoredEvent | null;
}

const THUMB_IDLE_MS = 8000;
const THUMB_MIN_INTERVAL_MS = 60_000;

/** Signature for comparing local scene changes on onChange (selection-only updates are equal). */
function elementsSignature(elements: readonly { id: string; version: number; versionNonce: number }[]): string {
  const parts: string[] = [];
  for (const el of elements) parts.push(`${el.id}:${el.version}:${el.versionNonce}`);
  return parts.join("|");
}

export function useBoardSocket(cfg: BootConfig, api: BoardApi | null): UseBoardSocketResult {
  const initiallyReadonly = !!cfg.view || cfg.level === "view";
  const [state, setState] = useState<BoardSocketState>({
    status: initiallyReadonly ? "readonly" : "connecting",
    lastSavedAt: null,
    gone: false,
    readonly: initiallyReadonly,
  });
  const [you, setYou] = useState<Peer | null>(null);
  const [peers, setPeers] = useState<Peer[]>([]);
  const [cursors, setCursors] = useState<RemoteCursor[]>([]);
  const [restored, setRestored] = useState<RestoredEvent | null>(null);

  type AnySync = V2Client | LegacySync;
  const syncRef = useRef<AnySync | null>(null);
  const modeRef = useRef<"v2" | "v1" | null>(null);
  const apiRef = useRef<BoardApi | null>(null);
  const readonlyRef = useRef(initiallyReadonly);
  const youRef = useRef<Peer | null>(null);
  const cursorSeqRef = useRef(0);
  const throttleRef = useRef<CursorThrottle | null>(null);
  if (!throttleRef.current) throttleRef.current = new CursorThrottle();

  const lastLocalElementsRef = useRef<El[]>([]);
  const lastLocalFilesRef = useRef<Files>({});
  const lastSceneSigRef = useRef("");
  const thumbDirtyRef = useRef(false);
  const thumbTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const lastThumbAtRef = useRef(0);

  useEffect(() => {
    apiRef.current = api;
  }, [api]);

  useEffect(() => {
    readonlyRef.current = !!cfg.view || cfg.level === "view" || state.readonly;
  }, [cfg, state.readonly]);

  useEffect(() => {
    youRef.current = you;
  }, [you]);

  const clearThumbTimer = useCallback(() => {
    if (thumbTimerRef.current !== null) {
      clearTimeout(thumbTimerRef.current);
      thumbTimerRef.current = null;
    }
  }, []);

  /** After 8 s idle with changes (and at most once a minute) PUT a 320x200 thumbnail SVG. */
  const scheduleThumbnail = useCallback(() => {
    if (modeRef.current !== "v2") return;
    clearThumbTimer();
    thumbTimerRef.current = setTimeout(() => {
      thumbTimerRef.current = null;
      const fire = async () => {
        if (!thumbDirtyRef.current) return;
        if (readonlyRef.current || modeRef.current !== "v2") return;
        const currentApi = apiRef.current;
        if (!currentApi) return;
        const now = Date.now();
        const since = now - lastThumbAtRef.current;
        if (lastThumbAtRef.current > 0 && since < THUMB_MIN_INTERVAL_MS) {
          thumbTimerRef.current = setTimeout(() => void fire(), THUMB_MIN_INTERVAL_MS - since);
          return;
        }
        thumbDirtyRef.current = false;
        lastThumbAtRef.current = now;
        try {
          const svg = await renderThumbnailSvg(currentApi);
          if (svg) await putBoardThumbnail(cfg, svg);
        } catch {
          // Thumbnails are best-effort and never block editing.
        }
      };
      void fire();
    }, THUMB_IDLE_MS);
  }, [clearThumbTimer, cfg]);

  useEffect(() => {
    if (!api) return;
    let active = true;
    let v2: V2Client | null = null;
    let legacy: LegacySync | null = null;

    const updateState = (next: Partial<BoardSocketState>) => {
      if (!active) return;
      setState((prev) => {
        const merged: BoardSocketState = {
          status: next.status ?? prev.status,
          lastSavedAt: next.lastSavedAt === undefined ? prev.lastSavedAt : next.lastSavedAt,
          gone: next.gone === undefined ? prev.gone : next.gone || prev.gone,
          readonly: next.readonly === undefined ? prev.readonly : next.readonly || prev.readonly,
        };
        if (
          merged.status === prev.status &&
          merged.lastSavedAt === prev.lastSavedAt &&
          merged.gone === prev.gone &&
          merged.readonly === prev.readonly
        ) {
          return prev;
        }
        return merged;
      });
    };

    const applyV1Scene = (scene: ApplyScene) => {
      if (!active) return;
      try {
        lastSceneSigRef.current = elementsSignature(scene.elements as unknown as { id: string; version: number; versionNonce: number }[]);
        const payload: UpdateSceneData = {
          elements: scene.elements as unknown as NonNullable<UpdateSceneData["elements"]>,
          captureUpdate: CaptureUpdateAction.NEVER,
        };
        if (scene.initial && scene.appState && typeof scene.appState.viewBackgroundColor === "string") {
          payload.appState = { viewBackgroundColor: scene.appState.viewBackgroundColor } as unknown as UpdateSceneData["appState"];
        }
        api.updateScene(payload);
        const files = Object.values(scene.files);
        if (files.length) {
          try {
            api.addFiles(files as unknown as Parameters<BoardApi["addFiles"]>[0]);
          } catch {
            // A malformed legacy file entry should not stop the scene from rendering.
          }
        }
        if (scene.initial && scene.fitToContent && scene.elements.some((el) => !el.isDeleted)) {
          setTimeout(() => {
            if (!active) return;
            try {
              api.scrollToContent(api.getSceneElements(), { fitToContent: true, animate: false });
            } catch {
              // ignore
            }
          }, 150);
        }
      } catch (err) {
        console.error("crab-board: failed to apply scene", err);
      }
    };

    const legacyHandlers: LegacySyncHandlers = {
      onStatus: (status, lastSavedAt, readonly) => {
        if (!active) return;
        setState((prev) =>
          prev.status === status && prev.lastSavedAt === lastSavedAt && prev.readonly === (prev.readonly || readonly)
            ? prev
            : { ...prev, status, lastSavedAt, readonly: prev.readonly || readonly },
        );
      },
      onApplyScene: applyV1Scene,
      onGone: () => {
        if (!active) return;
        setState((prev) => (prev.gone ? prev : { ...prev, gone: true }));
        setPeers([]);
        setCursors([]);
      },
    };

    const enterV1Fallback = () => {
      if (!active) return;
      if (v2) {
        v2.dispose();
        v2 = null;
      }
      modeRef.current = "v1";
      throttleRef.current?.reset();
      setPeers([]);
      setYou(null);
      setCursors([]);
      legacy = new LegacySync(cfg, legacyHandlers);
      syncRef.current = legacy;
      // Preserve any edits made before the v1 init replaced the canvas.
      if (!readonlyRef.current && lastLocalElementsRef.current.length) {
        legacy.localChange(lastLocalElementsRef.current, lastLocalFilesRef.current);
      }
    };

    /* ------------------------------------------------------------ v2 actions */

    const applyInitScene = (action: Extract<V2Action, { type: "init" }>) => {
      try {
        lastSceneSigRef.current = elementsSignature(
          action.elements as unknown as { id: string; version: number; versionNonce: number }[],
        );
        const payload: UpdateSceneData = {
          elements: action.elements as unknown as NonNullable<UpdateSceneData["elements"]>,
          captureUpdate: CaptureUpdateAction.NEVER,
        };
        if (action.initial && action.appState && typeof action.appState.viewBackgroundColor === "string") {
          payload.appState = {
            viewBackgroundColor: action.appState.viewBackgroundColor,
          } as unknown as UpdateSceneData["appState"];
        }
        api.updateScene(payload);
        if (action.initial && action.fitToContent && action.elements.some((el) => !el.isDeleted)) {
          setTimeout(() => {
            if (!active) return;
            try {
              api.scrollToContent(api.getSceneElements(), { fitToContent: true, animate: false });
            } catch {
              // ignore
            }
          }, 150);
        }
      } catch (err) {
        console.error("crab-board: failed to apply init scene", err);
      }
    };

    const applyPatchScene = (elements: El[]) => {
      try {
        const local = api.getSceneElements() as unknown as El[];
        const appState = api.getAppState();
        const reconciled = reconcileElements(
          local as unknown as Parameters<typeof reconcileElements>[0],
          elements as unknown as Parameters<typeof reconcileElements>[1],
          appState,
        ) as unknown as El[];
        lastSceneSigRef.current = elementsSignature(
          reconciled as unknown as { id: string; version: number; versionNonce: number }[],
        );
        api.updateScene({
          elements: reconciled as unknown as NonNullable<UpdateSceneData["elements"]>,
          captureUpdate: CaptureUpdateAction.NEVER,
        });
      } catch (err) {
        console.error("crab-board: failed to apply remote patch", err);
      }
    };

    const uploadFiles = async (files: Extract<V2Action, { type: "upload-files" }>["files"]) => {
      const client = v2;
      if (!client) return;
      const settled = await Promise.all(
        files.map(async (file) => ({ id: file.id, result: await uploadBoardFile(cfg, file) })),
      );
      if (!active) return;
      const ok: string[] = [];
      const permanent: string[] = [];
      const retry: string[] = [];
      for (const { id, result } of settled) {
        if (result.ok) ok.push(id);
        else if (result.status === 0 || result.status >= 500) retry.push(id);
        else permanent.push(id);
      }
      if (ok.length) client.markFilesUploaded(ok);
      if (permanent.length) client.markFilesUnavailable(permanent);
      if (retry.length) client.markFilesFailed(retry);
    };

    const fetchFiles = async (ids: string[]) => {
      const client = v2;
      if (!client) return;
      const fetched: Array<{ id: string; file: Awaited<ReturnType<typeof fetchBoardFile>> }> = await Promise.all(
        ids.map(async (id) => ({ id, file: await fetchBoardFile(cfg, id) })),
      );
      if (!active) return;
      const loaded: NonNullable<(typeof fetched)[number]["file"]>[] = [];
      for (const { id, file } of fetched) {
        if (file) {
          loaded.push(file);
          client.markFileFetched(id, true);
        } else {
          client.markFileFetched(id, false);
        }
      }
      if (loaded.length) {
        try {
          api.addFiles(loaded as unknown as Parameters<BoardApi["addFiles"]>[0]);
        } catch {
          // ignore malformed cached files
        }
      }
    };

    const addPeer = (peer: Peer) => {
      if (!peer || typeof peer.id !== "string") return;
      if (youRef.current?.id === peer.id) {
        setYou(peer);
        return;
      }
      setPeers((prev) => {
        const idx = prev.findIndex((p) => p.id === peer.id);
        if (idx >= 0) {
          const next = prev.slice();
          next[idx] = peer;
          return next;
        }
        return [...prev, peer];
      });
    };

    const removePeer = (id: string) => {
      if (youRef.current?.id === id) return;
      setPeers((prev) => (prev.some((p) => p.id === id) ? prev.filter((p) => p.id !== id) : prev));
      setCursors((prev) => (prev.some((c) => c.id === id) ? prev.filter((c) => c.id !== id) : prev));
    };

    const handleV2Action = (action: V2Action) => {
      if (!active) return;
      switch (action.type) {
        case "init": {
          setYou(action.you.id ? action.you : null);
          youRef.current = action.you.id ? action.you : null;
          setPeers(action.peers.filter((p) => p.id !== action.you.id));
          setCursors([]);
          applyInitScene(action);
          break;
        }
        case "apply-patch":
          applyPatchScene(action.elements);
          break;
        case "upload-files":
          void uploadFiles(action.files);
          break;
        case "fetch-files":
          void fetchFiles(action.ids);
          break;
        case "peer-join":
          addPeer(action.peer);
          break;
        case "peer-leave":
          removePeer(action.id);
          break;
        case "cursor": {
          const entry: RemoteCursor = {
            id: action.id,
            x: action.x,
            y: action.y,
            tool: action.tool as CursorTool,
            ...(action.sel ? { sel: action.sel } : {}),
            at: Date.now(),
            n: ++cursorSeqRef.current,
          };
          setCursors((prev) => {
            const idx = prev.findIndex((c) => c.id === entry.id);
            if (idx < 0) return [...prev, entry];
            const next = prev.slice();
            next[idx] = entry;
            return next;
          });
          break;
        }
        case "idle":
          setCursors((prev) => (prev.some((c) => c.id === action.id) ? prev.filter((c) => c.id !== action.id) : prev));
          break;
        case "restored":
          setRestored({ seq: action.seq, snapshotId: action.snapshotId, by: action.by, at: Date.now() });
          break;
        case "gone":
          setPeers([]);
          setCursors([]);
          clearThumbTimer();
          if (v2) {
            if (syncRef.current === v2) syncRef.current = null;
            v2.dispose();
            v2 = null;
          }
          break;
        case "fallback":
          enterV1Fallback();
          break;
        case "schedule-patch":
        case "cancel-patch":
        default:
          break;
      }
    };

    const client = new V2Client(
      {
        url: boardSocketUrl(cfg, { v2: true }),
        createSocket: (url: string): SocketLike => createBrowserSocket(url),
        offline: typeof navigator !== "undefined" && navigator.onLine === false,
      },
      {
        onUpdate: (result, v2State: V2State) => {
          if (!active) return;
          updateState(v2State);
          for (const action of result.actions) handleV2Action(action);
        },
        onFallback: enterV1Fallback,
      },
      { view: initiallyReadonly },
    );
    v2 = client;
    syncRef.current = client;
    modeRef.current = "v2";

    const onOffline = () => {
      if (modeRef.current === "v2" && v2) v2.goOffline();
    };
    const onOnline = () => {
      if (modeRef.current === "v2" && v2) v2.goOnline();
    };
    window.addEventListener("offline", onOffline);
    window.addEventListener("online", onOnline);

    const onVisibilityChange = () => {
      if (document.hidden) {
        throttleRef.current?.reset();
        if (modeRef.current === "v2" && v2) v2.noteIdle();
      }
    };
    document.addEventListener("visibilitychange", onVisibilityChange);

    return () => {
      active = false;
      document.removeEventListener("visibilitychange", onVisibilityChange);
      window.removeEventListener("offline", onOffline);
      window.removeEventListener("online", onOnline);
      clearThumbTimer();
      if (v2) {
        v2.dispose();
        v2 = null;
      }
      if (legacy) {
        legacy.dispose();
        legacy = null;
      }
      syncRef.current = null;
      modeRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [api, cfg]);

  const onChange = useCallback(
    (elements: BoardElements, _appState: ChangeArgs[1], files: BoardFiles) => {
      const elementsTyped = elements as unknown as El[];
      const filesTyped = files as unknown as Files;
      lastLocalElementsRef.current = elementsTyped;
      lastLocalFilesRef.current = filesTyped;

      const sync = syncRef.current;
      if (!sync) return;
      if (modeRef.current === "v2") (sync as V2Client).localChange(elementsTyped, filesTyped);
      else (sync as LegacySync).localChange(elementsTyped, filesTyped);

      if (modeRef.current === "v2" && !readonlyRef.current) {
        const sig = elementsSignature(elementsTyped);
        if (sig !== lastSceneSigRef.current) {
          lastSceneSigRef.current = sig;
          thumbDirtyRef.current = true;
          scheduleThumbnail();
        }
      }
    },
    [scheduleThumbnail],
  );

  const onPointerUpdate = useCallback((payload: PointerPayload) => {
    if (modeRef.current !== "v2" || readonlyRef.current) return;
    const sync = syncRef.current;
    if (!sync) return;
    if (typeof document !== "undefined" && document.hidden) return;
    const pointer = payload?.pointer;
    if (!pointer || !Number.isFinite(pointer.x) || !Number.isFinite(pointer.y)) return;
    const throttle = throttleRef.current;
    if (!throttle || !throttle.take()) return;
    let sel: string[] | undefined;
    const currentApi = apiRef.current;
    if (currentApi) {
      const selected = currentApi.getAppState().selectedElementIds;
      if (selected) {
        const ids = Object.keys(selected).filter((id) => selected[id]);
        if (ids.length) sel = ids;
      }
    }
    const tool: CursorTool = pointer.tool === "laser" ? "laser" : "pointer";
    (sync as V2Client).noteCursor(pointer.x, pointer.y, tool, sel);
  }, []);

  const sendIdle = useCallback(() => {
    throttleRef.current?.reset();
    if (modeRef.current === "v2" && syncRef.current) {
      (syncRef.current as V2Client).noteIdle();
    }
  }, []);

  return {
    ...state,
    onChange,
    onPointerUpdate,
    sendIdle,
    you,
    peers,
    cursors,
    restored,
  };
}
