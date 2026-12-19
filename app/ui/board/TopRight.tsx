import { useEffect, useReducer, useRef, useState } from "react";
import type { Peer } from "../../../shared/protocol";
import type { ConnStatus, TopRightProps } from "../../types";
import { PeerAvatars } from "../../board/PeerAvatars";
import { Avatar } from "../Avatar";
import { Button } from "../Button";
import { IconButton } from "../IconButton";
import { cx, focusRing } from "../cx";
import { Menu, MenuContent, MenuItem, MenuLink, MenuSeparator, MenuTrigger } from "../Menu";
import { MorphLabel } from "../MorphLabel";
import { RolePill } from "../RolePill";
import { ThemeContext } from "../theme";
import { ago, useBoardMeta, useLogout } from "./api";
import { LeaveDialog } from "./LeaveConfirm";
import { ShareDialog } from "./ShareDialog";

type Tone = "ok" | "busy" | "warn" | "bad" | "idle";

const DOT: Record<Tone, string> = {
  ok: "bg-ok",
  busy: "bg-primary",
  warn: "bg-warn",
  bad: "bg-bad",
  idle: "bg-idle",
};

function describe(status: ConnStatus, lastSavedAt: number | null, now: number): { tone: Tone; label: string } {
  switch (status) {
    case "live":
      return { tone: "ok", label: "Live" };
    case "saving":
      return { tone: "busy", label: "Saving…" };
    case "saved":
      return { tone: "ok", label: lastSavedAt ? `Saved · ${ago(lastSavedAt, now)}` : "Saved" };
    case "offline":
      return { tone: "warn", label: "Reconnecting…" };
    case "readonly":
      return { tone: "idle", label: "Read-only" };
    case "error":
      return { tone: "bad", label: "Connection error" };
    default:
      return { tone: "idle", label: "Connecting…" };
  }
}

/** Re-render every second while a "2s ago" label is on screen (every 15 s once it is minutes old). */
function useNow(active: boolean, since: number | null): number {
  const [, tick] = useReducer((n: number) => n + 1, 0);
  useEffect(() => {
    if (!active || !since) return;
    const id = setTimeout(tick, Date.now() - since < 60_000 ? 1000 : 15_000);
    return () => clearTimeout(id);
  });
  return Date.now();
}

export interface TopRightLiveProps extends TopRightProps {
  /** Other peers currently connected to the board (live avatars). */
  peers?: Peer[];
  /** This tab's own peer identity, if the room sent one. */
  you?: Peer | null;
  /** Controlled Share dialog, so the command palette can open it. Uncontrolled when omitted. */
  shareOpen?: boolean;
  onShareOpenChange?: (open: boolean) => void;
  onOpenPalette?: () => void;
  onOpenHistory?: () => void;
}

/**
 * Top-right cluster for the board page: live peer avatars, Share button (when
 * allowed) and the account menu. Mount inside Excalidraw's renderTopRightUI.
 * Needs QueryClientProvider and ToastProvider above it.
 */
export function TopRight({ cfg, status, theme, lastSavedAt, peers = [], shareOpen: shareOpenProp, onShareOpenChange, onOpenPalette, onOpenHistory }: TopRightLiveProps) {
  const shareRef = useRef<HTMLButtonElement>(null);
  const [shareOwn, setShareOwn] = useState(false);
  const shareOpen = shareOpenProp ?? shareOwn;
  const setShareOpen = onShareOpenChange ?? setShareOwn;
  const [leaveOpen, setLeaveOpen] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  const metaQuery = useBoardMeta(cfg);
  const logout = useLogout();
  const meta = metaQuery.data;
  const now = useNow(status === "saved", lastSavedAt);

  const user = cfg.user;
  const who = user ?? { name: "Guest", email: "guest" };
  const role = meta?.role ?? cfg.role ?? (cfg.view ? "viewer" : "editor");
  const canShare = cfg.canShare;
  const canLeave = !!user && !!(meta?.role ?? cfg.role) && (meta?.role ?? cfg.role) !== "owner";
  const { tone, label } = describe(status, lastSavedAt, now);
  const leaving = useRef(false);

  return (
    <ThemeContext.Provider value={theme}>
      <div className={cx(theme === "dark" && "dark", "flex items-center gap-2 font-sans text-sm text-ink")}>
        <PeerAvatars peers={peers} className="mr-0.5 max-narrow:hidden" />

        {onOpenPalette ? (
          <IconButton icon="search" label="Command palette (Ctrl+K)" onClick={onOpenPalette} data-testid="open-palette" className="max-narrow:size-11" />
        ) : null}
        {onOpenHistory ? (
          <IconButton icon="history" label="Version history" onClick={onOpenHistory} data-testid="open-history" className="max-narrow:size-11" />
        ) : null}

        {canShare ? (
          <Button ref={shareRef} variant="primary" icon="share" aria-label="Share board" onClick={() => setShareOpen(true)} className="max-narrow:w-11 max-narrow:px-0">
            <span className="max-narrow:hidden">Share</span>
          </Button>
        ) : null}

        <Menu open={menuOpen} onOpenChange={setMenuOpen}>
          <MenuTrigger asChild>
            <button
              type="button"
              data-testid="conn-status"
              data-status={status}
              aria-label={`Account menu. ${label}`}
              title={label}
              className={cx(
                "relative inline-flex size-9 flex-none cursor-pointer items-center justify-center rounded-md bg-surface-low transition-colors duration-100 max-narrow:size-11",
                "hover:bg-surface-high aria-expanded:bg-surface-high",
                focusRing,
              )}
            >
              <Avatar user={who} decorative />
              <span className="absolute right-0.5 bottom-0.5 size-3 rounded-full border-2 border-surface-low bg-surface-low">
                <span className={cx("block size-full rounded-full transition-colors duration-200", DOT[tone])} />
              </span>
            </button>
          </MenuTrigger>
          <MenuContent
            onCloseAutoFocus={(e) => {
              if (leaving.current) {
                e.preventDefault();
                leaving.current = false;
              }
            }}
          >
            <div className="flex items-center gap-2.5 px-1.5 pt-1.5 pb-2.5">
              <Avatar user={who} size="lg" decorative />
              <div className="min-w-0 flex-1 leading-tight">
                <div className="truncate font-semibold">{user ? user.name || user.email : "Guest"}</div>
                <div className="truncate text-[12.5px] text-muted">{user ? user.email : "Key link access"}</div>
              </div>
            </div>
            <div className="flex items-center justify-between gap-2 px-1.5 pb-2 text-[12.5px] text-muted">
              <span className="inline-flex items-center gap-1.5">
                {status === "saved" ? null : <span aria-hidden="true" className={cx("size-2 rounded-full", DOT[tone])} />}
                <MorphLabel state={status} check={status === "saved"}>
                  {label}
                </MorphLabel>
              </span>
              <RolePill role={role} />
            </div>
            <MenuSeparator />
            {onOpenPalette ? (
              <MenuItem icon="search" onSelect={onOpenPalette}>
                Command palette
              </MenuItem>
            ) : null}
            {onOpenHistory ? (
              <MenuItem icon="history" onSelect={onOpenHistory}>
                Version history
              </MenuItem>
            ) : null}
            <MenuLink href="/" icon="boards">
              Boards
            </MenuLink>
            {canLeave ? (
              <MenuItem
                icon="logout"
                onSelect={() => {
                  leaving.current = true;
                  setLeaveOpen(true);
                }}
              >
                Leave board
              </MenuItem>
            ) : null}
            {user ? (
              <MenuItem icon="logout" onSelect={(e) => (e.preventDefault(), logout.mutate())} disabled={logout.isPending}>
                {logout.isPending ? "Signing out…" : "Sign out"}
              </MenuItem>
            ) : (
              <MenuLink href={`/?board=${encodeURIComponent(cfg.board)}`} icon="login">
                Sign in
              </MenuLink>
            )}
          </MenuContent>
        </Menu>

        {canShare ? <ShareDialog cfg={cfg} open={shareOpen} onOpenChange={setShareOpen} originRef={shareRef} theme={theme} /> : null}
        {canLeave ? <LeaveDialog cfg={cfg} open={leaveOpen} onOpenChange={setLeaveOpen} /> : null}
      </div>
    </ThemeContext.Provider>
  );
}
