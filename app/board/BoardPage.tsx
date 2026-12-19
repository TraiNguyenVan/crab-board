import { useCallback, useEffect, useMemo, useState } from "react";
import { Excalidraw, MainMenu } from "@excalidraw/excalidraw";
import "@excalidraw/excalidraw/index.css";
import type { BootConfig } from "../../shared/api";
import type { Theme } from "../types";
import { BoardGone, TopRight, useCommandKey } from "../ui/board";
import { BoardExtras } from "./BoardExtras";
import { ToastProvider } from "../ui/Toast";
import { useBoardSocket, type BoardApi } from "./useBoardSocket";
import { CursorLayer } from "./cursors/CursorLayer";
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
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [shareOpen, setShareOpen] = useState(false);
  const openPalette = useCallback(() => setPaletteOpen((v) => !v), []);
  const openHistory = useCallback(() => setHistoryOpen(true), []);
  useCommandKey(openPalette);

  const handleApi = useCallback((next: BoardApi) => {
    setApi(next);
    if (import.meta.env.DEV) (window as unknown as { __api?: BoardApi }).__api = next;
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
    () => (
      <TopRight
        cfg={cfg}
        status={sync.status}
        theme={theme}
        lastSavedAt={sync.lastSavedAt}
        peers={sync.peers}
        you={sync.you}
        shareOpen={shareOpen}
        onShareOpenChange={setShareOpen}
        onOpenPalette={openPalette}
        onOpenHistory={openHistory}
      />
    ),
    [cfg, openHistory, openPalette, shareOpen, sync.lastSavedAt, sync.peers, sync.status, sync.you, theme],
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
      data-peers={sync.peers.length}
      onPointerLeave={sync.sendIdle}
    >
      <ToastProvider theme={theme}>
        <Excalidraw
          excalidrawAPI={handleApi}
          onChange={sync.onChange}
          onPointerUpdate={sync.onPointerUpdate}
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
            <MainMenu.DefaultItems.Help />
          </MainMenu>
        </Excalidraw>
        <CursorLayer cursors={sync.cursors} peers={sync.peers} api={api} />
        <BoardExtras
          cfg={cfg}
          theme={theme}
          readonly={readonly}
          paletteOpen={paletteOpen}
          onPaletteOpenChange={setPaletteOpen}
          historyOpen={historyOpen}
          onHistoryOpenChange={setHistoryOpen}
          onInvite={() => setShareOpen(true)}
          onToggleTheme={() => setTheme((t) => (t === "dark" ? "light" : "dark"))}
        />
      </ToastProvider>
    </div>
  );
}
