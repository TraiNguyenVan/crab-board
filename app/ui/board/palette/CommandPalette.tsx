import * as RadixDialog from "@radix-ui/react-dialog";
import { useEffect, useId, useMemo, useRef, useState } from "react";
import type { BootConfig } from "../../../../shared/api";
import type { Theme } from "../../../types";
import { DUR, EASE, gsap, matchMotion, useFlipList, useGSAP } from "../../../motion";
import { cx, focusRing } from "../../cx";
import { Icon, Spinner } from "../../Icon";
import { ThemeContext, useThemeClass } from "../../theme";
import { useMyBoards } from "../api";
import { buildCommands, loadRecent, pushRecent, type Command, type CommandId } from "./commands";
import { fuzzyFilter } from "./fuzzy";

interface Props {
  cfg: BootConfig;
  theme: Theme;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onRun: (id: CommandId) => void;
}

const storage = (): Storage | undefined => {
  try {
    return window.localStorage;
  } catch {
    return undefined;
  }
};

/** Ctrl/Cmd+K palette: fuzzy search over actions and boards. Arrow keys + Enter, Escape closes. */
export function CommandPalette({ cfg, theme, open, onOpenChange, onRun }: Props) {
  return (
    <ThemeContext.Provider value={theme}>
      <RadixDialog.Root open={open} onOpenChange={onOpenChange}>
        {open ? <PaletteBody cfg={cfg} onOpenChange={onOpenChange} onRun={onRun} /> : null}
      </RadixDialog.Root>
    </ThemeContext.Provider>
  );
}

function PaletteBody({ cfg, onOpenChange, onRun }: Omit<Props, "theme" | "open">) {
  const themeClass = useThemeClass();
  const theme: Theme = themeClass ? "dark" : "light";
  const [query, setQuery] = useState("");
  const [active, setActive] = useState(0);
  const [recent, setRecent] = useState<CommandId[]>(() => loadRecent(storage()));
  const me = useMyBoards(true, !!cfg.user);
  const content = useRef<HTMLDivElement>(null);
  const list = useRef<HTMLUListElement>(null);
  const listId = useId();

  const commands = useMemo(
    () =>
      buildCommands({
        board: cfg.board,
        canShare: cfg.canShare,
        signedIn: !!cfg.user,
        theme,
        boards: me.data?.boards ?? [],
      }),
    [cfg.board, cfg.canShare, cfg.user, theme, me.data],
  );

  const rows = useMemo(() => {
    if (!query.trim()) {
      const byId = new Map(commands.map((c) => [c.id, c]));
      const recents = recent.map((id) => byId.get(id)).filter((c): c is Command => !!c);
      const seen = new Set(recents.map((c) => c.id));
      return [
        ...recents.map((item) => ({ item, indices: [] as number[], section: "Recent" })),
        ...commands.filter((c) => !seen.has(c.id)).map((item) => ({ item, indices: [] as number[], section: item.group })),
      ];
    }
    return fuzzyFilter(query, commands).map((r) => ({ item: r.item, indices: r.indices, section: "Results" }));
  }, [query, commands, recent]);

  useEffect(() => setActive(0), [query]);
  const safeActive = Math.min(active, Math.max(rows.length - 1, 0));
  const activeId = rows[safeActive] ? `${listId}-${safeActive}` : undefined;

  useEffect(() => {
    list.current?.querySelector<HTMLElement>(`[data-index="${safeActive}"]`)?.scrollIntoView({ block: "nearest" });
  }, [safeActive]);

  useFlipList(list, [query], { enter: false });

  // Open: scale .98 -> 1 with a 6 px blur clearing (0.2 s expo.out). Reduced: a 150 ms fade.
  useGSAP(
    () => {
      const el = content.current;
      if (!el) return;
      const m = matchMotion({
        full: () => void gsap.fromTo(el, { scale: 0.98, opacity: 0, filter: "blur(6px)" }, { scale: 1, opacity: 1, filter: "blur(0px)", duration: 0.2, ease: EASE.out, clearProps: "transform,opacity,filter" }),
        reduced: () => void gsap.fromTo(el, { opacity: 0 }, { opacity: 1, duration: DUR.xs, clearProps: "opacity" }),
      });
      return () => m.revert();
    },
    { scope: content },
  );

  const run = (cmd: Command | undefined) => {
    if (!cmd) return;
    setRecent(pushRecent(storage(), cmd.id));
    onOpenChange(false);
    onRun(cmd.id);
  };

  const sections: Array<{ name: string; start: number; count: number }> = [];
  rows.forEach((r, i) => {
    const last = sections[sections.length - 1];
    if (last && last.name === r.section) last.count++;
    else sections.push({ name: r.section, start: i, count: 1 });
  });

  return (
    <RadixDialog.Portal>
      <div className={cx(themeClass, "font-sans text-ink")}>
        <RadixDialog.Overlay className="fixed inset-0 z-[110] bg-backdrop" />
        <div className="pointer-events-none fixed inset-0 z-[110] flex items-start justify-center p-3 pt-[12dvh] max-narrow:pt-4">
          <RadixDialog.Content
            ref={content}
            aria-label="Command palette"
            data-testid="command-palette"
            onOpenAutoFocus={(e) => {
              e.preventDefault();
              content.current?.querySelector<HTMLInputElement>("input")?.focus();
            }}
            // Keep keystrokes away from Excalidraw's document-level shortcuts.
            onKeyDown={(e) => e.stopPropagation()}
            className="pointer-events-auto flex max-h-[min(70dvh,32rem)] w-full max-w-xl flex-col overflow-hidden rounded-lg bg-island text-sm shadow-modal outline-none"
          >
            <RadixDialog.Title className="sr-only">Command palette</RadixDialog.Title>
            <RadixDialog.Description className="sr-only">
              Type to search actions and boards. Use the up and down arrow keys to move, Enter to run, Escape to close.
            </RadixDialog.Description>
            <div className="flex flex-none items-center gap-2 border-b border-line px-4">
              <Icon name="search" size={18} className="flex-none text-muted" />
              <input
                autoFocus
                role="combobox"
                aria-expanded="true"
                aria-controls={listId}
                aria-activedescendant={activeId}
                aria-autocomplete="list"
                aria-label="Search commands and boards"
                data-testid="palette-input"
                placeholder="Search commands and boards…"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "ArrowDown") (e.preventDefault(), setActive((safeActive + 1) % Math.max(rows.length, 1)));
                  else if (e.key === "ArrowUp") (e.preventDefault(), setActive((safeActive - 1 + rows.length) % Math.max(rows.length, 1)));
                  else if (e.key === "Home") (e.preventDefault(), setActive(0));
                  else if (e.key === "End") (e.preventDefault(), setActive(Math.max(rows.length - 1, 0)));
                  else if (e.key === "Enter" && !e.nativeEvent.isComposing) (e.preventDefault(), run(rows[safeActive]?.item));
                }}
                className="h-12 min-w-0 flex-1 border-0 bg-transparent text-base text-ink outline-none placeholder:text-muted max-narrow:h-14"
              />
              {me.isFetching ? <Spinner size={16} /> : null}
            </div>
            <ul ref={list} id={listId} role="listbox" aria-label="Commands" className="m-0 min-h-0 flex-1 list-none overflow-y-auto p-2" data-testid="palette-list">
              {rows.length === 0 ? (
                <li role="presentation" className="px-3 py-6 text-center text-muted" data-testid="palette-empty">
                  No matches for “{query}”.
                </li>
              ) : null}
              {sections.map((s) => (
                <li key={`${s.name}-${s.start}`} role="presentation">
                  <div className="px-3 pt-2 pb-1 text-[12px] font-semibold tracking-wide text-muted uppercase" aria-hidden="true">
                    {s.name}
                  </div>
                  <ul role="group" aria-label={s.name} className="m-0 list-none p-0">
                    {rows.slice(s.start, s.start + s.count).map((r, k) => {
                      const i = s.start + k;
                      return (
                        <li
                          key={r.item.id}
                          id={`${listId}-${i}`}
                          role="option"
                          aria-selected={i === safeActive}
                          data-index={i}
                          data-flip-id={r.item.id}
                          data-command={r.item.id}
                          onPointerMove={() => i !== safeActive && setActive(i)}
                          onClick={() => run(r.item)}
                          className={cx(
                            "flex min-h-11 cursor-pointer items-center gap-3 rounded-md px-3 py-2",
                            i === safeActive ? "bg-primary-light text-ink" : "text-ink",
                            focusRing,
                          )}
                        >
                          <Icon name={r.item.icon} size={18} className="flex-none text-muted" />
                          <span className="min-w-0 flex-1 truncate">
                            <Highlight text={r.item.label} indices={r.indices} />
                          </span>
                          {r.item.hint ? <span className="flex-none text-[12.5px] text-muted">{r.item.hint}</span> : null}
                        </li>
                      );
                    })}
                  </ul>
                </li>
              ))}
            </ul>
            <div className="flex flex-none items-center justify-between gap-3 border-t border-line px-4 py-2 text-[12.5px] text-muted max-narrow:hidden" aria-hidden="true">
              <span>↑↓ to move · Enter to run</span>
              <span>Esc to close</span>
            </div>
          </RadixDialog.Content>
        </div>
      </div>
    </RadixDialog.Portal>
  );
}

function Highlight({ text, indices }: { text: string; indices: number[] }) {
  if (!indices.length) return <>{text}</>;
  const set = new Set(indices);
  return (
    <>
      {Array.from(text).map((ch, i) => (set.has(i) ? <mark key={i} className="bg-transparent font-bold text-accent-ink">{ch}</mark> : ch))}
    </>
  );
}
