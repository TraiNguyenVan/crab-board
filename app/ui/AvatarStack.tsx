import { useRef } from "react";
import { usePresenceStack } from "../motion";
import { Avatar, type AvatarUser } from "./Avatar";
import { cx } from "./cx";

interface AvatarStackProps {
  users: (AvatarUser & { email: string })[];
  /** Avatars shown before collapsing into "+N". */
  max?: number;
  size?: "sm" | "md";
  className?: string;
}

/** Overlapping avatars of the people on a board. Joins pop in, leaves shrink out. */
export function AvatarStack({ users, max = 4, size = "md", className }: AvatarStackProps) {
  const ref = useRef<HTMLDivElement>(null);
  const shown = users.slice(0, max);
  const extra = users.length - shown.length;
  const entries = usePresenceStack(ref, shown, (u) => u.email);
  return (
    <div ref={ref} role="group" aria-label={`${users.length} ${users.length === 1 ? "person" : "people"} here`} className={cx("flex items-center", className)}>
      {entries.map(({ key, item }) => (
        <Avatar
          key={key}
          user={item}
          size={size}
          data-presence-key={key}
          title={item.name || item.email}
          className="-ml-1.5 ring-2 ring-island first:ml-0"
        />
      ))}
      {extra > 0 ? (
        <span
          className={cx(
            "-ml-1.5 inline-flex items-center justify-center rounded-full bg-surface-high text-[11px] font-semibold text-muted ring-2 ring-island",
            size === "sm" ? "size-5" : "size-6",
          )}
          title={`${extra} more`}
        >
          +{extra}
        </span>
      ) : null}
    </div>
  );
}
