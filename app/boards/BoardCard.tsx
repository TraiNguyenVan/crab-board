import { useRef, useState } from "react";
import type { BoardSummary, Role } from "../../shared/api";
import { useCardHover } from "../motion";
import { AvatarStack } from "../ui/AvatarStack";
import { cx, focusRing } from "../ui/cx";
import { Icon } from "../ui/Icon";
import { IconButton } from "../ui/IconButton";
import { Menu, MenuContent, MenuItem, MenuTrigger } from "../ui/Menu";
import { RolePill } from "../ui/RolePill";
import { useBoardMeta } from "../ui/board/api";
import { initials } from "../ui/Avatar";
import { thumbUrl } from "./api";
import { shortName, timeAgo } from "./time";

export interface BoardCardProps {
  board: BoardSummary;
  /** People connected right now (0 / undefined hides the badge). */
  live?: number;
  now: number;
  onRename: (b: BoardSummary, origin: HTMLElement | null) => void;
  onDelete: (b: BoardSummary, origin: HTMLElement | null) => void;
  onLeave: (b: BoardSummary) => void;
}

const ROLE_HINT: Record<Role, string> = { owner: "You own this board", editor: "You can edit", viewer: "View only" };

/** Thumbnail with an initials placeholder underneath: a missing thumbnail (404, offline, not drawn yet) just stays the placeholder. */
function Thumb({ board }: { board: BoardSummary }) {
  const [state, setState] = useState<"loading" | "ok" | "none">("loading");
  const label = initials({ name: board.title || board.name, email: board.name });
  return (
    <div
      data-thumb
      className="absolute inset-0 origin-center bg-surface-high"
      style={{ backgroundImage: "radial-gradient(var(--color-outline) 1px, transparent 1px)", backgroundSize: "12px 12px" }}
    >
      <span
        aria-hidden="true"
        className={cx(
          "absolute inset-0 flex items-center justify-center text-4xl font-bold tracking-wide text-primary/45 uppercase transition-opacity duration-200 select-none",
          state === "ok" && "opacity-0",
        )}
      >
        {label}
      </span>
      <img
        key={board.updatedAt}
        src={thumbUrl(board)}
        alt=""
        loading="lazy"
        decoding="async"
        draggable={false}
        onLoad={() => setState("ok")}
        onError={() => setState("none")}
        className={cx("absolute inset-0 size-full bg-white object-contain transition-opacity duration-200", state === "ok" ? "opacity-100" : "opacity-0")}
      />
    </div>
  );
}

export function BoardCard({ board, live, now, onRename, onDelete, onLeave }: BoardCardProps) {
  const ref = useRef<HTMLElement>(null);
  const menuRef = useRef<HTMLButtonElement>(null);
  const opening = useRef(false); // a dialog is taking focus: do not hand it back to the menu button
  useCardHover(ref);
  const meta = useBoardMeta({ board: board.name, key: "" });
  const members = meta.data?.members ?? [];
  const byEmail = new Map(members.map((m) => [m.email.toLowerCase(), m]));
  const editedAt = board.lastEditedAt ?? board.updatedAt;
  const editor = board.lastEditedBy ? shortName(board.lastEditedBy, byEmail.get(board.lastEditedBy.toLowerCase())?.name) : null;
  const title = board.title || board.name;
  const href = `/?board=${encodeURIComponent(board.name)}`;

  return (
    <article
      ref={ref}
      aria-label={title}
      className="group relative flex h-full flex-col overflow-hidden rounded-lg border border-line bg-island transition-[border-color,box-shadow] duration-200 hover:border-primary-light hover:shadow-[0_12px_24px_-8px_rgb(105_101_219/0.28)] has-[a:focus-visible]:border-primary"
    >
      <div className="relative aspect-[16/10] overflow-hidden border-b border-line">
        <Thumb board={board} />
        {live ? (
          <span className="absolute top-2 left-2 inline-flex items-center gap-1.5 rounded-full bg-island py-0.5 pr-2 pl-1.5 text-[11.5px] font-semibold text-ok shadow-island" aria-label={`${live} here now`}>
            <i aria-hidden="true" className="live-dot size-[7px] rounded-full bg-ok" />
            {live} here
          </span>
        ) : null}
      </div>
      <div className="flex flex-1 flex-col gap-1 px-3.5 pt-3 pb-3.5">
        <h3 className="m-0 min-w-0 pr-8 text-[15px] leading-tight font-bold">
          <a
            href={href}
            className={cx("block truncate rounded-sm text-ink no-underline after:absolute after:inset-0 after:content-[''] hover:no-underline", focusRing)}
            title={title}
          >
            {title}
          </a>
        </h3>
        <p className="m-0 truncate text-[12.5px] text-muted">
          <span className="font-mono">/{board.name}</span>
        </p>
        <p className="m-0 text-[12.5px] text-muted">{editedAt ? `Edited ${timeAgo(editedAt, now)}${editor ? ` by ${editor}` : ""}` : "Not edited yet"}</p>
        <div className="mt-auto flex items-center justify-between gap-2 pt-2.5">
          <div className="min-h-6 min-w-0">
            {members.length ? <AvatarStack users={members} max={4} size="sm" /> : null}
          </div>
          <span title={ROLE_HINT[board.role]}>
            <RolePill role={board.role} />
          </span>
        </div>
      </div>
      <div className="absolute top-1.5 right-1.5 z-10">
        <Menu>
          <MenuTrigger asChild>
            <IconButton ref={menuRef} icon="dots" label={`Actions for ${title}`} size="sm" className="bg-island/80 backdrop-blur-sm" />
          </MenuTrigger>
          <MenuContent
            onCloseAutoFocus={(e) => {
              if (opening.current) e.preventDefault();
              opening.current = false;
            }}
          >
            <MenuItem asChild>
              <a href={href}>
                <Icon name="boards" />
                <span>Open</span>
              </a>
            </MenuItem>
            {board.role === "owner" ? (
              <>
                <MenuItem icon="edit" onSelect={() => {
                    opening.current = true;
                    onRename(board, menuRef.current);
                  }}>
                  Rename
                </MenuItem>
                <MenuItem icon="trash" danger onSelect={() => {
                    opening.current = true;
                    onDelete(board, menuRef.current);
                  }}>
                  Delete…
                </MenuItem>
              </>
            ) : (
              <MenuItem icon="logout" danger onSelect={() => onLeave(board)}>
                Leave board
              </MenuItem>
            )}
          </MenuContent>
        </Menu>
      </div>
    </article>
  );
}
