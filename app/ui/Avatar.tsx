import { useState, type HTMLAttributes } from "react";
import { cx } from "./cx";

/** Same palette and hash as worker/room/presence.ts, so a person keeps their colour. */
export const AVATAR_PALETTE = ["#6965db", "#e03131", "#2f9e44", "#1971c2", "#f08c00", "#9c36b5", "#0c8599", "#d6336c"];

export const colorFor = (s: string | undefined | null): string => {
  let h = 0;
  for (const ch of String(s || "?")) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  return AVATAR_PALETTE[h % AVATAR_PALETTE.length]!;
};

export interface AvatarUser {
  name?: string;
  email?: string;
  picture?: string;
}

export const initials = (u: AvatarUser | null | undefined): string => {
  const base = String((u && (u.name || u.email)) || "?")
    .split("@")[0]!
    .trim();
  const parts = base.split(/[\s._-]+/).filter(Boolean);
  return ((parts[0] || "?")[0]! + (parts.length > 1 ? parts[1]![0]! : "")).slice(0, 2);
};

const lin = (c: number) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
/** White or near-black initials, whichever has the higher contrast on the hashed colour (keeps AA). */
const inkOn = (hex: string): string => {
  const n = parseInt(hex.slice(1), 16);
  const L = 0.2126 * lin((n >> 16) / 255) + 0.7152 * lin(((n >> 8) & 255) / 255) + 0.0722 * lin((n & 255) / 255);
  return 1.05 / (L + 0.05) >= (L + 0.05) / 0.0722 ? "#ffffff" : "#1b1b1f";
};

const SIZES = { sm: "size-5 text-[10px]", md: "size-6 text-[11px]", lg: "size-9 text-sm" } as const;

interface AvatarProps extends HTMLAttributes<HTMLSpanElement> {
  user: AvatarUser | null | undefined;
  size?: keyof typeof SIZES;
  /** Hide from assistive tech when the person's name is printed next to it. */
  decorative?: boolean;
}

/** Initials sit underneath, the photo on top; a photo that fails to load is dropped. */
export function Avatar({ user, size = "md", decorative, className, style, ...rest }: AvatarProps) {
  const [broken, setBroken] = useState<string | null>(null);
  const bg = colorFor(user && (user.email || user.name));
  const photo = user?.picture && broken !== user.picture ? user.picture : null;
  const label = user?.name || user?.email || "Unknown";
  return (
    <span
      role={decorative ? undefined : "img"}
      aria-label={decorative ? undefined : label}
      aria-hidden={decorative || undefined}
      className={cx(
        "relative inline-flex flex-none select-none items-center justify-center overflow-hidden rounded-full font-bold uppercase leading-none",
        SIZES[size],
        className,
      )}
      style={{ background: bg, color: inkOn(bg), ...style }}
      {...rest}
    >
      {initials(user)}
      {photo ? (
        <img
          src={photo}
          alt=""
          referrerPolicy="no-referrer"
          className="absolute inset-0 size-full object-cover"
          onError={() => setBroken(photo)}
        />
      ) : null}
    </span>
  );
}
