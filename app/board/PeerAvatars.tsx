import { useRef } from "react";
import type { Peer } from "../../shared/protocol";
import { usePresenceStack } from "../motion";
import { Avatar } from "../ui/Avatar";
import { cx } from "../ui/cx";

/**
 * Live avatar stack of the other people currently connected to the board.
 * Joins pop in and leaves shrink out via `usePresenceStack` (reduced motion:
 * opacity only). Colours come from the room's peer colour so the same person
 * matches their cursor everywhere.
 */
export function PeerAvatars({ peers, max = 4, className }: { peers: Peer[]; max?: number; className?: string }) {
  const ref = useRef<HTMLDivElement>(null);
  const shown = peers.slice(0, max);
  const extra = peers.length - shown.length;
  const entries = usePresenceStack(ref, shown, (p) => p.id);

  if (!entries.length) return null;

  return (
    <div
      ref={ref}
      data-testid="live-avatars"
      role="group"
      aria-label={`${peers.length} ${peers.length === 1 ? "person" : "people"} here`}
      className={cx("flex items-center", className)}
    >
      {entries.map(({ key, item, leaving }) => (
        <Avatar
          key={key}
          data-presence-key={key}
          data-testid="peer-avatar"
          data-peer-id={item.id}
          data-leaving={leaving ? "1" : undefined}
          user={{ name: item.name, email: item.name, picture: item.picture }}
          size="md"
          title={`${item.name}${item.guest ? " (guest)" : item.level === "view" ? " · viewer" : " · editor"}`}
          className="-ml-1.5 ring-2 ring-island first:ml-0"
          style={{ background: item.color || undefined, color: "#ffffff" }}
        />
      ))}
      {extra > 0 ? (
        <span
          className="-ml-1.5 inline-flex size-6 items-center justify-center rounded-full bg-surface-high text-[11px] font-semibold text-muted ring-2 ring-island"
          title={`${extra} more`}
        >
          +{extra}
        </span>
      ) : null}
    </div>
  );
}
