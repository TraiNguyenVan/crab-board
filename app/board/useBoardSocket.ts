import { useCallback, useEffect, useRef, useState, type ComponentProps } from "react";
import { CaptureUpdateAction, Excalidraw } from "@excalidraw/excalidraw";
import type { BootConfig } from "../../shared/api";
import type { El, Files } from "../../shared/protocol";
import type { ConnStatus } from "../types";
import { LegacySync, type LegacySyncHandlers } from "./legacySync";
import type { ApplyScene } from "./sync-core";

type ExcalidrawProps = ComponentProps<typeof Excalidraw>;
export type BoardApi = Parameters<NonNullable<ExcalidrawProps["excalidrawAPI"]>>[0];
type ChangeArgs = Parameters<NonNullable<ExcalidrawProps["onChange"]>>;
export type BoardElements = ChangeArgs[0];
export type BoardFiles = ChangeArgs[2];
type UpdateSceneData = Parameters<BoardApi["updateScene"]>[0];

export interface BoardSocketState {
  status: ConnStatus;
  lastSavedAt: number | null;
  gone: boolean;
  readonly: boolean;
}

export interface UseBoardSocketResult extends BoardSocketState {
  onChange: (elements: BoardElements, appState: ChangeArgs[1], files: BoardFiles) => void;
}

export function useBoardSocket(cfg: BootConfig, api: BoardApi | null): UseBoardSocketResult {
  const initiallyReadonly = !!cfg.view || cfg.level === "view";
  const [state, setState] = useState<BoardSocketState>({
    status: initiallyReadonly ? "readonly" : "connecting",
    lastSavedAt: null,
    gone: false,
    readonly: initiallyReadonly,
  });
  const syncRef = useRef<LegacySync | null>(null);

  useEffect(() => {
    if (!api) return;
    let active = true;

    const applyScene = (scene: ApplyScene) => {
      if (!active) return;
      try {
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

    const handlers: LegacySyncHandlers = {
      onStatus: (status, lastSavedAt, readonly) => {
        if (!active) return;
        setState((prev) =>
          prev.status === status && prev.lastSavedAt === lastSavedAt && prev.readonly === (prev.readonly || readonly)
            ? prev
            : { ...prev, status, lastSavedAt, readonly: prev.readonly || readonly },
        );
      },
      onApplyScene: applyScene,
      onGone: () => {
        if (!active) return;
        setState((prev) => ({ ...prev, gone: true }));
      },
    };

    const sync = new LegacySync(cfg, handlers);
    syncRef.current = sync;
    return () => {
      active = false;
      sync.dispose();
      if (syncRef.current === sync) syncRef.current = null;
    };
  }, [api, cfg]);

  const onChange = useCallback((elements: BoardElements, _appState: ChangeArgs[1], files: BoardFiles) => {
    syncRef.current?.localChange(elements as unknown as El[], files as unknown as Files);
  }, []);

  return { ...state, onChange };
}
