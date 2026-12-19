/**
 * /dev/ui: every component in every state, light and dark. Development only.
 * Hover/focus cells are forced with data-force="hover|focus" (see tokens.css); the rest
 * of the page is live, so tab through it and try the dialogs with the keyboard.
 */
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import type { ConnStatus, Theme } from "../../types";
import {
  AVATAR_PALETTE,
  Avatar,
  AvatarStack,
  Button,
  Dialog,
  ICON_NAMES,
  Icon,
  IconButton,
  Input,
  Field,
  Menu,
  MenuContent,
  MenuItem,
  MenuLink,
  MenuSeparator,
  MenuTrigger,
  MorphLabel,
  RolePill,
  Select,
  Sheet,
  Skeleton,
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
  ToastProvider,
  useToast,
  type ButtonVariant,
} from "..";
import { BoardGone, ShareDialog, TopRight } from "../board";
import { nav } from "../board/api";
import { BOARD_ID, configFor, createDb, installMockApi, mock, type Persona } from "./mockApi";

installMockApi();

const STATUSES: ConnStatus[] = ["connecting", "live", "saving", "saved", "offline", "readonly", "error"];
const VARIANTS: ButtonVariant[] = ["primary", "secondary", "outline", "danger", "ghost"];

function Section({ id, title, note, children }: { id: string; title: string; note?: string; children: ReactNode }) {
  return (
    <section id={id} className="scroll-mt-24 border-t border-line py-8">
      <h2 className="m-0 text-xl font-semibold">{title}</h2>
      {note ? <p className="mt-1 mb-0 max-w-prose text-[13px] text-muted">{note}</p> : null}
      <div className="mt-5 flex flex-col gap-5">{children}</div>
    </section>
  );
}

function Row({ label, children }: { label?: string; children: ReactNode }) {
  return (
    <div className="flex flex-col gap-2">
      {label ? <div className="text-xs font-semibold tracking-[0.06em] text-muted uppercase">{label}</div> : null}
      <div className="flex flex-wrap items-end gap-x-6 gap-y-4">{children}</div>
    </div>
  );
}

function Cell({ label, children, className }: { label: string; children: ReactNode; className?: string }) {
  return (
    <div className={`flex flex-col items-start gap-1.5 ${className ?? ""}`}>
      {children}
      <span className="text-[11.5px] text-muted">{label}</span>
    </div>
  );
}

/* ------------------------------------------------------------------ pieces */

function Buttons() {
  return (
    <Section id="buttons" title="Button" note="Renders an <a> when given href. Loading keeps focus (aria-disabled) and ignores clicks.">
      {VARIANTS.map((v) => (
        <Row key={v} label={v}>
          <Cell label="default">
            <Button variant={v}>Label</Button>
          </Cell>
          <Cell label="hover">
            <Button variant={v} data-force="hover">
              Label
            </Button>
          </Cell>
          <Cell label="focus">
            <Button variant={v} data-force="focus">
              Label
            </Button>
          </Cell>
          <Cell label="disabled">
            <Button variant={v} disabled>
              Label
            </Button>
          </Cell>
          <Cell label="loading">
            <Button variant={v} loading>
              Saving
            </Button>
          </Cell>
          <Cell label="icon">
            <Button variant={v} icon="share">
              Share
            </Button>
          </Cell>
          <Cell label="small">
            <Button variant={v} size="sm">
              Label
            </Button>
          </Cell>
        </Row>
      ))}
      <Row label="as link">
        <Cell label="href">
          <Button href="/" icon="boards" variant="primary">
            Your boards
          </Button>
        </Cell>
      </Row>
    </Section>
  );
}

function IconButtons() {
  return (
    <Section id="icon-button" title="IconButton" note="label is required: it is the accessible name and the tooltip.">
      <Row>
        <Cell label="default">
          <IconButton icon="copy" label="Copy" />
        </Cell>
        <Cell label="hover">
          <IconButton icon="copy" label="Copy" data-force="hover" />
        </Cell>
        <Cell label="focus">
          <IconButton icon="copy" label="Copy" data-force="focus" />
        </Cell>
        <Cell label="disabled">
          <IconButton icon="copy" label="Copy" disabled />
        </Cell>
        <Cell label="danger">
          <IconButton icon="trash" label="Remove" variant="danger" />
        </Cell>
        <Cell label="danger hover">
          <IconButton icon="trash" label="Remove" variant="danger" data-force="hover" />
        </Cell>
        <Cell label="small">
          <IconButton icon="close" label="Close" size="sm" />
        </Cell>
      </Row>
    </Section>
  );
}

function Icons() {
  return (
    <Section id="icons" title="Icon set" note="Outline, 24 grid, one stroke weight. No emoji anywhere.">
      <div className="grid grid-cols-[repeat(auto-fill,minmax(6.5rem,1fr))] gap-3">
        {ICON_NAMES.map((n) => (
          <div key={n} className="flex flex-col items-center gap-2 rounded-md bg-surface-low py-3 text-ink">
            <Icon name={n} size={22} />
            <span className="text-[11.5px] text-muted">{n}</span>
          </div>
        ))}
      </div>
    </Section>
  );
}

const BROKEN = "https://invalid.invalid/missing.jpg";
const PHOTO =
  "data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 36 36'%3E%3Crect width='36' height='36' fill='%23f1c27d'/%3E%3Ccircle cx='18' cy='15' r='6' fill='%23333'/%3E%3Cpath d='M6 36c0-8 5-12 12-12s12 4 12 12z' fill='%23333'/%3E%3C/svg%3E";

const PEEPS = [
  { email: "mai.tran@gmail.com", name: "Mai Tran" },
  { email: "jonas.keller@gmail.com", name: "Jonas Keller" },
  { email: "priya.n@gmail.com", name: "Priya Nair" },
  { email: "sam@example.org", name: "" },
  { email: "ana.ruiz@gmail.com", name: "Ana Ruiz" },
  { email: "li.wei@gmail.com", name: "Li Wei" },
  { email: "tomas.b@gmail.com", name: "Tomás B" },
];

function Avatars() {
  const [n, setN] = useState(3);
  const users = PEEPS.slice(0, n);
  return (
    <Section id="avatar" title="Avatar, AvatarStack, RolePill" note="Initials sit under the photo, colour is hashed from the email; a photo that fails to load is dropped.">
      <Row label="avatar">
        <Cell label="sm">
          <Avatar user={PEEPS[0]} size="sm" />
        </Cell>
        <Cell label="md">
          <Avatar user={PEEPS[0]} />
        </Cell>
        <Cell label="lg">
          <Avatar user={PEEPS[0]} size="lg" />
        </Cell>
        <Cell label="photo">
          <Avatar user={{ ...PEEPS[4], picture: PHOTO }} size="lg" />
        </Cell>
        <Cell label="photo failed">
          <Avatar user={{ ...PEEPS[2], picture: BROKEN }} size="lg" />
        </Cell>
        <Cell label="email only">
          <Avatar user={{ email: "sam.o.neil@example.org" }} size="lg" />
        </Cell>
        <Cell label="unknown">
          <Avatar user={null} size="lg" />
        </Cell>
      </Row>
      <Row label="palette (text colour picked for contrast)">
        {AVATAR_PALETTE.map((c, i) => (
          <Cell key={c} label={c}>
            <PaletteAvatar index={i} />
          </Cell>
        ))}
      </Row>
      <Row label="stack (joins pop in with the one overshoot; leaves shrink)">
        <Cell label={`${users.length} people`} className="min-h-9 justify-center">
          <AvatarStack users={users} max={4} />
        </Cell>
        <Cell label="" className="flex-row items-center gap-2">
          <Button size="sm" icon="plus" onClick={() => setN((x) => Math.min(PEEPS.length, x + 1))}>
            Join
          </Button>
          <Button size="sm" onClick={() => setN((x) => Math.max(0, x - 1))}>
            Leave
          </Button>
        </Cell>
        <Cell label="empty" className="min-h-9 justify-center">
          <AvatarStack users={[]} />
          <span className="text-[13px] text-muted">Only you here</span>
        </Cell>
      </Row>
      <Row label="role pill">
        <RolePill role="owner" />
        <RolePill role="editor" />
        <RolePill role="viewer" />
      </Row>
    </Section>
  );
}

/** Finds an email that hashes onto palette slot `index`. */
function PaletteAvatar({ index }: { index: number }) {
  const email = useMemo(() => {
    for (let i = 0; i < 5000; i++) {
      const e = `user${i}@x.io`;
      let h = 0;
      for (const ch of e) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
      if (h % AVATAR_PALETTE.length === index) return e;
    }
    return "x@x.io";
  }, [index]);
  return <Avatar user={{ name: "Ab", email }} size="lg" />;
}

function Inputs() {
  const [role, setRole] = useState("viewer");
  return (
    <Section id="inputs" title="Input, Select, Field" note="Native select keeps touch and keyboard behaviour; the Field wires label, hint and error to the control.">
      <Row label="input">
        <Cell label="empty (placeholder)">
          <Input aria-label="Email" placeholder="name@gmail.com" className="w-52" />
        </Cell>
        <Cell label="filled">
          <Input aria-label="Title" defaultValue="Design crit" className="w-52" />
        </Cell>
        <Cell label="hover">
          <Input aria-label="Hover" defaultValue="Hover" data-force="hover" className="w-52" />
        </Cell>
        <Cell label="focus">
          <Input aria-label="Focus" defaultValue="Focus" data-force="focus" className="w-52" />
        </Cell>
        <Cell label="disabled">
          <Input aria-label="Disabled" defaultValue="Disabled" disabled className="w-52" />
        </Cell>
        <Cell label="error">
          <Input aria-label="Error" defaultValue="nope" invalid className="w-52" />
        </Cell>
      </Row>
      <Row label="select">
        <Cell label="default">
          <Select aria-label="Role" value={role} onChange={(e) => setRole(e.target.value)}>
            <option value="viewer">viewer</option>
            <option value="editor">editor</option>
          </Select>
        </Cell>
        <Cell label="hover">
          <Select aria-label="Role" defaultValue="editor" data-force="hover">
            <option value="editor">editor</option>
          </Select>
        </Cell>
        <Cell label="focus">
          <Select aria-label="Role" defaultValue="editor" data-force="focus">
            <option value="editor">editor</option>
          </Select>
        </Cell>
        <Cell label="disabled">
          <Select aria-label="Role" disabled defaultValue="viewer">
            <option value="viewer">viewer</option>
          </Select>
        </Cell>
        <Cell label="error">
          <Select aria-label="Role" invalid defaultValue="">
            <option value="" disabled>
              choose a role
            </option>
          </Select>
        </Cell>
      </Row>
      <Row label="field">
        <Field label="Board title" hint="Shown to everyone on the board." className="w-64">
          {(p) => <Input {...p} defaultValue="Design crit" />}
        </Field>
        <Field label="Email address" error="That does not look like an email address." className="w-64">
          {(p) => <Input {...p} defaultValue="mai@" />}
        </Field>
      </Row>
      <Row label="skeleton (loading)">
        <Skeleton className="h-9 w-52" />
        <Skeleton className="size-9 rounded-full" />
      </Row>
    </Section>
  );
}

function TabsDemo() {
  return (
    <Section id="tabs" title="Tabs" note="Arrow keys move between tabs. The active pill glides with Flip; with reduced motion it just swaps.">
      <Tabs defaultValue="people">
        <TabsList aria-label="Demo tabs">
          <TabsTrigger value="people">People</TabsTrigger>
          <TabsTrigger value="link">Link</TabsTrigger>
          <TabsTrigger value="history">History</TabsTrigger>
          <TabsTrigger value="off" disabled>
            Disabled
          </TabsTrigger>
        </TabsList>
        <TabsContent value="people">Who can see and edit this board.</TabsContent>
        <TabsContent value="link">Create an invite link.</TabsContent>
        <TabsContent value="history">Earlier versions.</TabsContent>
      </Tabs>
    </Section>
  );
}

function MenuDemo() {
  const { toast } = useToast();
  return (
    <Section id="menu" title="Menu" note="Radix dropdown: arrow keys, type-ahead, Escape returns focus to the trigger.">
      <Row>
        <Menu>
          <MenuTrigger asChild>
            <Button icon="user">Open menu</Button>
          </MenuTrigger>
          <MenuContent>
            <MenuLink href="#menu" icon="boards">
              Boards
            </MenuLink>
            <MenuItem icon="copy" onSelect={() => toast("Copied.")}>
              Copy link
            </MenuItem>
            <MenuItem icon="share" disabled>
              Share (disabled)
            </MenuItem>
            <MenuSeparator />
            <MenuItem icon="trash" danger onSelect={() => toast({ message: "Nothing was deleted.", kind: "error" })}>
              Delete board
            </MenuItem>
          </MenuContent>
        </Menu>
      </Row>
    </Section>
  );
}

function DialogDemo({ theme }: { theme: Theme }) {
  const [open, setOpen] = useState<"dialog" | "sheet" | "gone" | null>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  return (
    <Section id="dialog" title="Dialog, Sheet, BoardGone" note="Opens from the trigger button. Sheet is the bottom sheet used under 730 px. Press Escape or click outside to close.">
      <Row>
        <Button ref={trigger} onClick={() => setOpen("dialog")}>
          Open dialog
        </Button>
        <Button onClick={() => setOpen("sheet")}>Open sheet</Button>
        <Button onClick={() => setOpen("gone")}>BoardGone (dev: Esc closes)</Button>
      </Row>
      <Dialog open={open === "dialog"} onOpenChange={(o) => !o && setOpen(null)} title="Dialog title" description="A short description of what happens here." originRef={trigger}>
        <div className="pt-3">
          <Field label="Name">{(p) => <Input {...p} placeholder="Type here" />}</Field>
          <div className="mt-4 flex justify-end gap-2">
            <Button onClick={() => setOpen(null)}>Cancel</Button>
            <Button variant="primary" onClick={() => setOpen(null)}>
              Save
            </Button>
          </div>
        </div>
      </Dialog>
      <Sheet open={open === "sheet"} onOpenChange={(o) => !o && setOpen(null)} title="Sheet title">
        <p className="mt-3 mb-0 text-[13px] text-muted">Slides up from the bottom edge on every screen size.</p>
        <div className="mt-4 flex justify-end">
          <Button variant="primary" onClick={() => setOpen(null)}>
            Done
          </Button>
        </div>
      </Sheet>
      {open === "gone" ? <BoardGone theme={theme} onDismiss={() => setOpen(null)} /> : null}
    </Section>
  );
}

function ToastDemo() {
  const { toast } = useToast();
  return (
    <Section id="toast" title="Toast" note="Stack with aria-live. Pauses on hover and focus. Same id replaces a toast.">
      <Row>
        <Button onClick={() => toast("Link copied.")}>Info</Button>
        <Button onClick={() => toast({ message: "Renamed.", kind: "success" })}>Success</Button>
        <Button onClick={() => toast({ message: "Could not save. Check your connection and try again.", kind: "error" })}>Error</Button>
        <Button
          onClick={() =>
            toast({ message: "Removed jonas.keller@gmail.com.", action: { label: "Undo", onAction: () => toast({ message: "Restored.", kind: "success" }) } })
          }
        >
          With Undo
        </Button>
        <Button onClick={() => ["One", "Two", "Three"].forEach((m) => toast(`${m} of three.`))}>Stack three</Button>
      </Row>
    </Section>
  );
}

function MorphDemo() {
  const [i, setI] = useState(0);
  const states = [
    { s: "saving", t: "Saving…" },
    { s: "saved", t: "Saved · 2s ago" },
    { s: "offline", t: "Reconnecting…" },
  ];
  const cur = states[i % states.length]!;
  return (
    <Section id="morph" title="MorphLabel" note="Text cross-fades and the check mark draws on when the state flips (the status line in the account menu).">
      <Row>
        <span className="inline-flex w-40 text-sm">
          <MorphLabel state={cur.s} check={cur.s === "saved"}>
            {cur.t}
          </MorphLabel>
        </span>
        <Button size="sm" onClick={() => setI((x) => x + 1)}>
          Next state
        </Button>
      </Row>
    </Section>
  );
}

/* ------------------------------------------------------------------ board overlay */

function BoardDemo({ persona, setPersona, theme, lastSavedAt, onSave }: { persona: Persona; setPersona: (p: Persona) => void; theme: Theme; lastSavedAt: number | null; onSave: () => void }) {
  const cfg = useMemo(() => configFor(persona), [persona]);
  const [status, setStatus] = useState<ConnStatus>("saved");
  const [shareOpen, setShareOpen] = useState(false);
  const shareBtn = useRef<HTMLButtonElement>(null);
  return (
    <Section id="board" title="TopRight, ShareDialog" note="Live against a mocked API: the Network row at the top adds latency or fails the next request, so you can watch optimistic updates roll back.">
      <Row>
        <label className="flex flex-col gap-1 text-[13px] font-semibold">
          Person
          <Select value={persona} onChange={(e) => setPersona(e.target.value as Persona)}>
            <option value="owner">owner</option>
            <option value="editor">editor (member)</option>
            <option value="viewer">viewer (member)</option>
            <option value="guest">guest (key link)</option>
          </Select>
        </label>
        <label className="flex flex-col gap-1 text-[13px] font-semibold">
          Connection
          <Select
            value={status}
            onChange={(e) => {
              setStatus(e.target.value as ConnStatus);
              if (e.target.value === "saved") onSave();
            }}
          >
            {STATUSES.map((s) => (
              <option key={s}>{s}</option>
            ))}
          </Select>
        </label>
        <Button ref={shareBtn} icon="share" onClick={() => setShareOpen(true)}>
          Open ShareDialog directly
        </Button>
      </Row>
      <div className="relative h-44 overflow-hidden rounded-lg border border-line bg-surface-low">
        <div className="absolute inset-0 grid place-items-center text-[13px] text-muted">Excalidraw canvas stands here</div>
        <div className="absolute top-4 right-4">
          <TopRight key={persona} cfg={cfg} status={status} theme={theme} lastSavedAt={lastSavedAt} />
        </div>
      </div>
      <Row label="every status (open the avatar menu to read it)">
        {STATUSES.map((s) => (
          <Cell key={s} label={s}>
            <TopRight cfg={{ ...cfg, canShare: false }} status={s} theme={theme} lastSavedAt={Date.now() - 2000} />
          </Cell>
        ))}
      </Row>
      <ShareDialog cfg={cfg} open={shareOpen} onOpenChange={setShareOpen} originRef={shareBtn} theme={theme} />
    </Section>
  );
}

/* ------------------------------------------------------------------ page */

function Gallery() {
  const [theme, setTheme] = useState<Theme>(() => (matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light"));
  const [persona, setPersona] = useState<Persona>("owner");
  const [emptyBoard, setEmptyBoard] = useState(false);
  const [lastSavedAt, setLastSavedAt] = useState<number | null>(Date.now() - 2000);
  const [log, setLog] = useState<string[]>([]);
  const { toast } = useToast();
  const ctl = mock.ctl;
  const [latency, setLatency] = useState("350");
  const [failNext, setFailNext] = useState(false);

  mock.persona = persona;
  const client = useMemo(
    () => new QueryClient({ defaultOptions: { queries: { staleTime: 10_000, retry: false } } }),
    // a new board state and cache whenever the person or the empty toggle changes
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [persona, emptyBoard],
  );
  useMemo(() => {
    mock.db = createDb(emptyBoard);
  }, [persona, emptyBoard]);

  useEffect(() => {
    document.documentElement.classList.toggle("dark", theme === "dark");
    document.documentElement.style.colorScheme = theme;
  }, [theme]);

  useEffect(() => {
    mock.onRequest = (line) => {
      setLog((l) => [line, ...l].slice(0, 4));
      setFailNext(mock.ctl.failNext);
    };
    const realGo = nav.go;
    nav.go = (url) => toast({ message: `Would navigate to ${url}`, id: "nav" });
    document.title = "Crab Board · UI gallery";
    return () => {
      nav.go = realGo;
    };
  }, [toast]);

  return (
    <QueryClientProvider client={client}>
      <div className="min-h-dvh bg-island font-sans text-ink">
        <header className="sticky top-0 z-40 border-b border-line bg-island/95 backdrop-blur-sm">
          <div className="mx-auto flex max-w-5xl flex-wrap items-center gap-x-5 gap-y-2 px-5 py-3">
            <h1 className="m-0 text-lg font-semibold">Crab Board UI</h1>
            <nav aria-label="Sections" className="flex flex-wrap gap-x-3 text-[13px]">
              {["buttons", "icon-button", "icons", "avatar", "inputs", "tabs", "menu", "dialog", "toast", "morph", "board"].map((s) => (
                <a key={s} href={`#${s}`} className="text-accent-ink underline-offset-2 hover:underline">
                  {s}
                </a>
              ))}
            </nav>
            <div className="ml-auto flex items-center gap-2">
              <Button size="sm" icon={theme === "dark" ? "sun" : "moon"} onClick={() => setTheme((t) => (t === "dark" ? "light" : "dark"))}>
                {theme === "dark" ? "Light" : "Dark"}
              </Button>
            </div>
          </div>
          <div className="mx-auto flex max-w-5xl flex-wrap items-center gap-x-5 gap-y-2 px-5 pb-3 text-[13px]">
            <span className="font-semibold">Network (mock)</span>
            <label className="flex items-center gap-2">
              Latency
              <Select
                className="normal-case"
                value={latency}
                onChange={(e) => {
                  setLatency(e.target.value);
                  ctl.latency = Number(e.target.value);
                }}
              >
                <option value="0">0 ms</option>
                <option value="350">350 ms</option>
                <option value="1500">1.5 s</option>
              </Select>
            </label>
            <label className="flex items-center gap-2">
              <input
                type="checkbox"
                checked={failNext}
                onChange={(e) => {
                  setFailNext(e.target.checked);
                  ctl.failNext = e.target.checked;
                }}
                className="size-4 accent-primary"
              />
              Fail the next request
            </label>
            <label className="flex items-center gap-2">
              <input type="checkbox" checked={emptyBoard} onChange={(e) => setEmptyBoard(e.target.checked)} className="size-4 accent-primary" />
              Empty board (owner only)
            </label>
            <span className="truncate font-mono text-xs text-muted" aria-live="off">
              {log[0] ?? "no requests yet"}
            </span>
          </div>
        </header>
        <main className="mx-auto max-w-5xl px-5 pb-24">
          <p className="mt-6 mb-0 max-w-prose text-[13px] text-muted">
            Board id <code className="font-mono">{BOARD_ID}</code>. To check reduced motion, emulate <code className="font-mono">prefers-reduced-motion: reduce</code> in the browser devtools
            (Rendering tab) and reopen the dialogs.
          </p>
          <Buttons />
          <IconButtons />
          <Icons />
          <Avatars />
          <Inputs />
          <TabsDemo />
          <MenuDemo />
          <DialogDemo theme={theme} />
          <ToastDemo />
          <MorphDemo />
          <BoardDemo persona={persona} setPersona={setPersona} theme={theme} lastSavedAt={lastSavedAt} onSave={() => setLastSavedAt(Date.now())} />
        </main>
      </div>
    </QueryClientProvider>
  );
}

export default function GalleryRoot() {
  return (
    <ToastProvider>
      <Gallery />
    </ToastProvider>
  );
}
