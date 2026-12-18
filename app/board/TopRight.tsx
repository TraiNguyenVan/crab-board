import { useEffect, useState } from "react";
import type { ConnStatus, Theme, TopRightProps } from "../types";

const STATUS_LABEL: Record<ConnStatus, string> = {
  connecting: "Connecting…",
  live: "Live",
  saving: "Saving…",
  saved: "Saved",
  offline: "Offline — edits kept locally",
  readonly: "View only",
  error: "Connection error",
};

function savedAgo(lastSavedAt: number, now: number): string {
  const seconds = Math.max(0, Math.floor((now - lastSavedAt) / 1000));
  if (seconds < 2) return "";
  if (seconds < 60) return ` · ${seconds}s ago`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return ` · ${minutes}m ago`;
  const hours = Math.floor(minutes / 60);
  return ` · ${hours}h ago`;
}

/**
 * Placeholder for the Wave 2 UI kit. Exposes the connection state through the
 * native renderTopRightUI slot and leaves disabled controls where Share and
 * the account menu will land.
 */
export function TopRight({ cfg, status, theme, lastSavedAt }: TopRightProps) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (status !== "saved" || lastSavedAt == null) return;
    setNow(Date.now());
    const id = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(id);
  }, [status, lastSavedAt]);

  const label = status === "saved" && lastSavedAt != null ? `Saved${savedAgo(lastSavedAt, now)}` : STATUS_LABEL[status];
  const role = cfg.role ?? (cfg.level === "view" ? "viewer" : "editor");

  return (
    <div className="crab-topright" data-testid="board-topright" data-theme={theme} data-board={cfg.board}>
      <span
        className={`crab-status crab-status-${status}`}
        data-testid="conn-status"
        data-status={status}
        role="status"
        aria-live="polite"
        title={label}
      >
        <span className="crab-status-dot" aria-hidden="true" />
        <span data-testid="conn-status-label">{label}</span>
      </span>
      <span className="crab-role" data-testid="role-pill" data-role={role}>
        {role}
      </span>
      <button
        type="button"
        className="crab-placeholder-control"
        data-testid="placeholder-share"
        disabled
        title="Placeholder — the Share dialog arrives with the UI kit"
      >
        Share
      </button>
      <button
        type="button"
        className="crab-placeholder-control"
        data-testid="placeholder-account"
        disabled
        title={cfg.user?.name ? `Placeholder — account menu for ${cfg.user.name}` : "Placeholder — account menu arrives with the UI kit"}
      >
        {cfg.user?.name || "Account"}
      </button>
    </div>
  );
}
