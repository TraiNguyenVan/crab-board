import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import type { BoardSummary, HomeConfig } from "../../shared/api";
import { useFlipList } from "../motion";
import { useGridIntro } from "../motion";
import type { Theme } from "../types";
import { Avatar } from "../ui/Avatar";
import { Button } from "../ui/Button";
import { cx, focusRing } from "../ui/cx";
import { Icon } from "../ui/Icon";
import { Menu, MenuContent, MenuItem, MenuLink, MenuSeparator, MenuTrigger } from "../ui/Menu";
import { Tabs, TabsList, TabsTrigger } from "../ui/Tabs";
import { ToastProvider, useToast } from "../ui/Toast";
import { useLogout } from "../ui/board/api";
import { leaveRequest, meKey, useLiveCounts, useMe, withoutBoard } from "./api";
import { BoardCard } from "./BoardCard";
import { CreateBoardDialog, DeleteBoardDialog, RenameBoardDialog } from "./dialogs";
import { DelayedActions } from "./delayed";
import { atCap, visibleBoards, type BoardTab } from "./filter";
import "../styles/boards.css";

const LEAVE_UNDO_MS = 7000;

function useSystemTheme(): Theme {
  const query = "(prefers-color-scheme: dark)";
  const [theme, setTheme] = useState<Theme>(() => (typeof matchMedia === "function" && matchMedia(query).matches ? "dark" : "light"));
  useEffect(() => {
    if (typeof matchMedia !== "function") return;
    const mq = matchMedia(query);
    const on = () => setTheme(mq.matches ? "dark" : "light");
    mq.addEventListener("change", on);
    return () => mq.removeEventListener("change", on);
  }, []);
  useEffect(() => {
    document.documentElement.classList.toggle("dark", theme === "dark");
    document.documentElement.dataset.theme = theme;
  }, [theme]);
  return theme;
}

/** Re-render every `ms` so "Edited 2 min ago" stays true. */
function useNow(ms = 30_000): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), ms);
    return () => clearInterval(t);
  }, [ms]);
  return now;
}

const isTyping = (t: EventTarget | null) => {
  const el = t as HTMLElement | null;
  return !!el && (el.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName));
};

export function BoardsPage({ home }: { home: HomeConfig }) {
  const theme = useSystemTheme();
  return (
    <ToastProvider theme={theme}>
      <Boards home={home} />
    </ToastProvider>
  );
}

function Boards({ home }: { home: HomeConfig }) {
  const qc = useQueryClient();
  const { toast } = useToast();
  const me = useMe(home);
  const live = useLiveCounts();
  const logout = useLogout();
  const now = useNow();

  const [tab, setTab] = useState<BoardTab>("all");
  const [query, setQuery] = useState("");
  const [notice, setNotice] = useState<string | null>(home.error);
  const [createOpen, setCreateOpen] = useState(false);
  const [renaming, setRenaming] = useState<BoardSummary | null>(null);
  const [deleting, setDeleting] = useState<BoardSummary | null>(null);
  const [leaving, setLeaving] = useState<ReadonlySet<string>>(new Set());
  const searchRef = useRef<HTMLInputElement>(null);
  const newRef = useRef<HTMLButtonElement>(null);
  const originRef = useRef<HTMLElement | null>(null);
  const gridRef = useRef<HTMLUListElement>(null);
  const delayed = useRef(new DelayedActions(LEAVE_UNDO_MS)).current;

  const boards = me.data.boards;
  const owned = me.data.owned ?? 0;
  const cap = me.data.cap ?? 0;
  const full = atCap(owned, cap);
  const shown = useMemo(() => visibleBoards(boards, tab, query, leaving), [boards, tab, query, leaving]);
  const ownedCount = boards.filter((b) => b.role === "owner").length;
  const sharedCount = boards.length - ownedCount;

  useFlipList(gridRef, [shown.map((b) => b.name).join("|")], { selector: "[data-flip-id]", enter: true, scale: true });
  useGridIntro(gridRef, shown.length > 0);

  // A leave the user already saw succeed must not be lost when the tab closes.
  useEffect(() => {
    const flush = () => delayed.flush();
    window.addEventListener("pagehide", flush);
    return () => window.removeEventListener("pagehide", flush);
  }, [delayed]);

  // `/` focuses search, `N` starts a new board (never while typing or with a dialog open).
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.metaKey || e.ctrlKey || e.altKey || isTyping(e.target) || document.querySelector('[role="dialog"],[role="alertdialog"],[role="menu"]')) return;
      if (e.key === "/") {
        e.preventDefault();
        searchRef.current?.focus();
      } else if (e.key === "n" || e.key === "N") {
        e.preventDefault();
        openCreate();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });

  const openCreate = () => {
    originRef.current = newRef.current;
    setCreateOpen(true);
  };

  const setLeaving1 = useCallback((name: string, on: boolean) => {
    setLeaving((prev) => {
      const next = new Set(prev);
      if (on) next.add(name);
      else next.delete(name);
      return next;
    });
  }, []);

  const leave = (b: BoardSummary) => {
    const email = home.user.email.toLowerCase();
    const title = b.title || b.name;
    setLeaving1(b.name, true);
    delayed.schedule(b.name, async () => {
      toast({ id: `leave-${b.name}`, message: `Leaving “${title}”…` });
      try {
        await leaveRequest(b.name, email);
        qc.setQueryData(meKey, (cur: typeof me.data | undefined) => (cur ? withoutBoard(cur, b.name) : cur));
        toast({ id: `leave-${b.name}`, message: `Left “${title}”.`, kind: "success" });
        void qc.invalidateQueries({ queryKey: meKey });
      } catch (err) {
        toast({ id: `leave-${b.name}`, message: err instanceof Error ? err.message : "Could not leave the board.", kind: "error" });
      } finally {
        setLeaving1(b.name, false);
      }
    });
    toast({
      id: `leave-${b.name}`,
      message: `Leaving “${title}”…`,
      // The delayed request owns the deadline and removes Undo when it starts.
      duration: 0,
      onPauseChange: (paused) => delayed.setPaused(b.name, paused),
      action: {
        label: "Undo",
        onAction: () => {
          if (delayed.cancel(b.name)) setLeaving1(b.name, false);
        },
      },
    });
  };

  const clearFilters = () => {
    setQuery("");
    setTab("all");
    searchRef.current?.focus();
  };

  const liveCounts = live.data ?? {};
  const user = home.user;
  const resultNote =
    shown.length === 0 ? "No boards match." : `${shown.length} ${shown.length === 1 ? "board" : "boards"}${query || tab !== "all" ? " shown" : ""}`;

  return (
    <div className="min-h-dvh bg-page font-sans text-ink">
      <header className="sticky top-0 z-20 border-b border-line bg-island/90 backdrop-blur-md">
        <div className="mx-auto flex max-w-6xl flex-wrap items-center gap-x-3 gap-y-2 px-4 py-2.5 sm:px-6">
          <a href="/" className={cx("mr-auto flex items-center gap-2.5 rounded-sm text-base font-bold text-ink no-underline hover:no-underline", focusRing)}>
            <span aria-hidden="true" className="grid size-7 place-items-center rounded-lg bg-primary text-on-primary">
              <Icon name="edit" size={16} />
            </span>
            Crab Board
          </a>
          <div role="search" className="order-last flex h-9 w-full items-center gap-2 rounded-md bg-surface-high px-2.5 text-sm text-muted focus-within:outline-2 focus-within:outline-offset-2 focus-within:outline-primary sm:order-none sm:w-64 max-narrow:h-11">
            <Icon name="search" size={16} />
            <input
              ref={searchRef}
              type="search"
              aria-label="Search boards"
              placeholder="Search boards"
              value={query}
              autoComplete="off"
              onChange={(e) => setQuery(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Escape" && query) {
                  e.preventDefault();
                  setQuery("");
                }
              }}
              className="min-w-0 flex-1 appearance-none border-0 bg-transparent text-ink outline-none placeholder:text-muted [&::-webkit-search-cancel-button]:hidden"
            />
            <kbd aria-hidden="true" className="rounded-sm bg-island px-1.5 py-0.5 text-[11px] font-semibold text-muted shadow-[0_1px_0_var(--color-line)] max-narrow:hidden">
              /
            </kbd>
          </div>
          <Menu>
            <MenuTrigger asChild>
              <button type="button" aria-label={`Account menu for ${user.name || user.email}`} className={cx("cursor-pointer rounded-full", focusRing)}>
                <Avatar user={user} size="md" decorative />
              </button>
            </MenuTrigger>
            <MenuContent>
              <div className="px-2 pt-1 pb-1.5">
                <div className="max-w-56 truncate text-sm font-semibold">{user.name || user.email}</div>
                {user.name ? <div className="max-w-56 truncate text-[13px] text-muted">{user.email}</div> : null}
              </div>
              <MenuSeparator />
              <MenuLink icon="user" href="/privacy">
                Privacy
              </MenuLink>
              <MenuItem icon="logout" onSelect={() => logout.mutate()}>
                Sign out
              </MenuItem>
            </MenuContent>
          </Menu>
        </div>
      </header>

      <main className="mx-auto max-w-6xl px-4 pt-6 pb-16 sm:px-6">
        {notice ? (
          <div role="alert" className="mb-4 flex items-start gap-2 rounded-md border border-danger/40 bg-danger/10 px-3 py-2.5 text-sm text-danger">
            <Icon name="alert" className="mt-0.5 flex-none" />
            <span className="min-w-0 flex-1 [overflow-wrap:anywhere]">{notice}</span>
            <button type="button" aria-label="Dismiss" onClick={() => setNotice(null)} className={cx("cursor-pointer rounded-sm p-0.5", focusRing)}>
              <Icon name="close" size={16} />
            </button>
          </div>
        ) : null}

        <div className="flex flex-wrap items-end justify-between gap-x-4 gap-y-3">
          <div>
            <h1 className="m-0 text-2xl leading-tight font-bold">Your boards</h1>
            <p className="mt-1 mb-0 text-[13px] text-muted">
              {user.email}
              {cap > 0 ? ` · ${owned} of ${cap} boards owned` : ""}
            </p>
          </div>
          <Button ref={newRef} variant="primary" icon="plus" onClick={openCreate} aria-keyshortcuts="N">
            New board
          </Button>
        </div>

        <div className="mt-4 flex flex-wrap items-center justify-between gap-3">
          <Tabs value={tab} onValueChange={(v) => setTab(v as BoardTab)}>
            <TabsList aria-label="Filter boards">
              <TabsTrigger value="all">All · {boards.length}</TabsTrigger>
              <TabsTrigger value="owned">Owned · {ownedCount}</TabsTrigger>
              <TabsTrigger value="shared">Shared with me · {sharedCount}</TabsTrigger>
            </TabsList>
          </Tabs>
          <p aria-live="polite" className="m-0 text-[13px] text-muted">
            {resultNote}
          </p>
        </div>

        {full ? (
          <p className="mt-3 mb-0 text-[13px] text-muted">You have reached the board limit ({cap}). Delete a board to free a slot.</p>
        ) : null}

        <ul ref={gridRef} className="m-0 mt-4 grid list-none grid-cols-[repeat(auto-fill,minmax(min(100%,16.5rem),1fr))] gap-4 p-0">
          {shown.map((b) => (
            <li key={b.name} data-flip-id={b.name} className="min-w-0">
              <BoardCard
                board={b}
                live={liveCounts[b.name]}
                now={now}
                onRename={(board, origin) => {
                  originRef.current = origin;
                  setRenaming(board);
                }}
                onDelete={(board, origin) => {
                  originRef.current = origin;
                  setDeleting(board);
                }}
                onLeave={leave}
              />
            </li>
          ))}
        </ul>

        {shown.length === 0 ? (
          <Empty
            hasBoards={boards.length > 0}
            tab={tab}
            query={query}
            onClear={clearFilters}
            onCreate={openCreate}
          />
        ) : null}
      </main>

      <CreateBoardDialog
        open={createOpen}
        onOpenChange={setCreateOpen}
        originRef={originRef}
        existing={boards.map((b) => b.name)}
        owned={owned}
        cap={cap}
        onCreated={({ name, title }) =>
          toast({ message: `Created “${title}”.`, kind: "success", action: { label: "Open", onAction: () => window.location.assign(`/?board=${encodeURIComponent(name)}`) } })
        }
      />
      <RenameBoardDialog board={renaming} open={!!renaming} onOpenChange={(o) => !o && setRenaming(null)} originRef={originRef} />
      <DeleteBoardDialog board={deleting} open={!!deleting} onOpenChange={(o) => !o && setDeleting(null)} originRef={originRef} />
    </div>
  );
}

function Empty({ hasBoards, tab, query, onClear, onCreate }: { hasBoards: boolean; tab: BoardTab; query: string; onClear: () => void; onCreate: () => void }) {
  if (!hasBoards) {
    return (
      <div className="mx-auto mt-10 max-w-sm rounded-lg border border-dashed border-outline px-6 py-10 text-center">
        <h2 className="m-0 text-lg font-bold">No boards yet</h2>
        <p className="mt-1.5 mb-4 text-sm text-muted">Create a board and decide who can view or edit it. Boards you are invited to show up here too.</p>
        <Button variant="primary" icon="plus" onClick={onCreate}>
          Create your first board
        </Button>
      </div>
    );
  }
  const what = query.trim() ? `No boards match “${query.trim()}”.` : tab === "owned" ? "You don't own any boards yet." : "No boards have been shared with you.";
  return (
    <div className="mx-auto mt-10 max-w-sm text-center">
      <p className="m-0 text-sm text-muted">{what}</p>
      {query || tab !== "all" ? (
        <Button className="mt-3" onClick={onClear}>
          Show all boards
        </Button>
      ) : null}
    </div>
  );
}


