import { useCallback } from "react";
import type { BootConfig } from "../../shared/api";
import type { Theme } from "../types";
import { CommandPalette, HistoryPanel, boardUrl, useCopyViewerLink, type CommandId } from "../ui/board";
import { nav } from "../ui/board/api";

interface Props {
  cfg: BootConfig;
  theme: Theme;
  readonly: boolean;
  paletteOpen: boolean;
  onPaletteOpenChange: (open: boolean) => void;
  historyOpen: boolean;
  onHistoryOpenChange: (open: boolean) => void;
  onInvite: () => void;
  onToggleTheme: () => void;
}

/**
 * Stage 5 overlays: Ctrl/Cmd+K palette and the version-history panel. Mounted inside the
 * ToastProvider (Undo toasts) and QueryClientProvider; owns no board state.
 */
export function BoardExtras({ cfg, theme, readonly, paletteOpen, onPaletteOpenChange, historyOpen, onHistoryOpenChange, onInvite, onToggleTheme }: Props) {
  const copyViewerLink = useCopyViewerLink(cfg);

  const run = useCallback(
    (id: CommandId) => {
      if (id === "history") onHistoryOpenChange(true);
      else if (id === "invite") cfg.canShare && onInvite();
      else if (id === "copy-viewer-link") void copyViewerLink();
      else if (id === "toggle-theme") onToggleTheme();
      else if (id === "boards") nav.go("/");
      else if (id.startsWith("board:")) nav.go(boardUrl(id.slice("board:".length)));
    },
    [cfg.canShare, copyViewerLink, onHistoryOpenChange, onInvite, onToggleTheme],
  );

  return (
    <>
      <CommandPalette cfg={cfg} theme={theme} open={paletteOpen} onOpenChange={onPaletteOpenChange} onRun={run} />
      <HistoryPanel cfg={cfg} theme={theme} open={historyOpen} onClose={() => onHistoryOpenChange(false)} canRestore={!readonly} />
    </>
  );
}
