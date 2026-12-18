import { useCallback, useEffect, useMemo, useState } from "react";
import { Excalidraw, MainMenu } from "@excalidraw/excalidraw";
import "@excalidraw/excalidraw/index.css";
import type { BootConfig } from "../../shared/api";
import type { Theme } from "../types";
import { BoardGone } from "./BoardGone";
import { TopRight } from "./TopRight";
import { useBoardSocket, type BoardApi } from "./useBoardSocket";
import "./board.css";

function initialTheme(): Theme {
  if (typeof window !== "undefined" && typeof window.matchMedia === "function") {
    return window.matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light";
  }
  return "light";
}

export function BoardPage({ cfg }: { cfg: BootConfig }) {
  const [api, setApi] = useState<BoardApi | null>(null);
  const [theme, setTheme] = useState<Theme>(initialTheme);
  const sync = useBoardSocket(cfg, api);

  const handleApi = useCallback((next: BoardApi) => {
    setApi(next);
    // Kept for debugging and the local Playwright smoke test, like the old page.
    (window as unknown as { __api?: BoardApi }).__api = next;
  }, []);

  useEffect(() => {
    document.documentElement.classList.toggle("dark", theme === "dark");
    document.documentElement.dataset.theme = theme;
  }, [theme]);

  const initialData = useMemo(
    () => ({ appState: { viewBackgroundColor: "#ffffff" } }),
    [],
  );

  const renderTopRightUI = useCallback(
    () => <TopRight cfg={cfg} status={sync.status} theme={theme} lastSavedAt={sync.lastSavedAt} />,
    [cfg, sync.lastSavedAt, sync.status, theme],
  );

  const showToast = useCallback(
    (message: string) => {
      try {
        api?.setToast({ message, duration: 2500, closable: true });
      } catch {
        // Placeholder toast is best-effort.
      }
    },
    [api],
  );

  const readonly = !!cfg.view || cfg.level === "view" || sync.readonly;

  if (sync.gone) return <BoardGone theme={theme} />;

  return (
    <div
      className="crab-board"
      data-testid="board-page"
      data-board={cfg.board}
      data-level={readonly ? "view" : "edit"}
      data-theme={theme}
    >
      <Excalidraw
        excalidrawAPI={handleApi}
        onChange={sync.onChange}
        initialData={initialData}
        viewModeEnabled={readonly}
        theme={theme}
        name={cfg.board}
        renderTopRightUI={renderTopRightUI}
        UIOptions={{ canvasActions: { toggleTheme: false } }}
      >
        <MainMenu>
          <MainMenu.DefaultItems.SaveAsImage />
          <MainMenu.DefaultItems.Export />
          <MainMenu.DefaultItems.ToggleTheme onSelect={(next) => setTheme(next === "dark" ? "dark" : "light")} />
          {!readonly && <MainMenu.DefaultItems.ClearCanvas />}
          <MainMenu.Separator />
          <MainMenu.Item onSelect={() => showToast("Share dialog is coming with the UI kit.")}>
            Share board (placeholder)
          </MainMenu.Item>
          <MainMenu.Item onSelect={() => showToast("Board settings are coming with the UI kit.")}>
            Board settings (placeholder)
          </MainMenu.Item>
          <MainMenu.Separator />
          <MainMenu.DefaultItems.Help />
        </MainMenu>
      </Excalidraw>
    </div>
  );
}
