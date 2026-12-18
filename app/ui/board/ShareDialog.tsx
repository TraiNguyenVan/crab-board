import { useEffect, useRef, useState, type FormEvent, type ReactNode, type RefObject } from "react";
import type { BoardMetaResponse, BootConfig, InviteResponse, Member } from "../../../shared/api";
import { DUR, EASE, gsap, matchMotion, useFlipList, useGSAP } from "../../motion";
import type { Theme } from "../../types";
import { Avatar } from "../Avatar";
import { Button } from "../Button";
import { Dialog } from "../Dialog";
import { IconButton } from "../IconButton";
import { Field, Input, SectionLabel, Select, Skeleton } from "../Input";
import { MorphLabel } from "../MorphLabel";
import { RolePill } from "../RolePill";
import { useToast } from "../Toast";
import { ThemeContext } from "../theme";
import { cx } from "../cx";
import { Icon } from "../Icon";
import {
  type EditableRole,
  useBoardMeta,
  useCreateInvite,
  useDeleteBoard,
  useRemoveMember,
  useRename,
  useSetMember,
} from "./api";
import { LeavePanel } from "./LeaveConfirm";

export interface ShareDialogProps {
  cfg: BootConfig;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** The Share button: the dialog grows out of it. */
  originRef?: RefObject<HTMLElement | null>;
  theme?: Theme;
}

type Step = "main" | "delete" | "leave";

/**
 * Share dialog (bottom sheet under 730 px). Needs a QueryClientProvider and, for toasts,
 * a ToastProvider above it. Everything it changes shows immediately and rolls back on error.
 */
export function ShareDialog({ cfg, open, onOpenChange, originRef, theme }: ShareDialogProps) {
  const metaQuery = useBoardMeta(cfg);
  const [step, setStep] = useState<Step>("main");
  const navigated = useRef(false);
  const meta = metaQuery.data;
  const title = meta?.title || cfg.board;

  useEffect(() => {
    if (!open) {
      const t = setTimeout(() => setStep("main"), 300); // after the exit animation
      return () => clearTimeout(t);
    }
  }, [open]);

  const go = (s: Step) => {
    navigated.current = true;
    setStep(s);
  };

  const heading = step === "delete" ? `Delete “${title}”?` : step === "leave" ? "Leave this board?" : `Share “${title}”`;

  let body: ReactNode;
  if (metaQuery.isPending) body = <LoadingBody />;
  else if (metaQuery.isError || !meta)
    body = (
      <div className="pt-4">
        <p role="alert" className="m-0 flex items-start gap-2 text-sm text-danger">
          <Icon name="alert" className="mt-0.5" />
          <span>{metaQuery.error?.message || "Could not load sharing settings."}</span>
        </p>
        <Button className="mt-3" icon="undo" loading={metaQuery.isFetching} onClick={() => metaQuery.refetch()}>
          Try again
        </Button>
      </div>
    );
  else if (!meta.signedIn) body = <SignedOutBody cfg={cfg} />;
  else if (step === "delete") body = <DeletePanel cfg={cfg} title={title} onCancel={() => go("main")} />;
  else if (step === "leave") body = <LeavePanel cfg={cfg} onCancel={() => go("main")} />;
  else body = <MainBody cfg={cfg} meta={meta} go={go} />;

  const dialog = (
    <Dialog open={open} onOpenChange={onOpenChange} title={heading} originRef={originRef}>
      <StepFade key={step + String(metaQuery.isPending)} animate={navigated.current}>
        {body}
      </StepFade>
    </Dialog>
  );
  return theme ? <ThemeContext.Provider value={theme}>{dialog}</ThemeContext.Provider> : dialog;
}

/** Quick cross-fade when the dialog swaps between its main view and a confirmation step. */
function StepFade({ children, animate }: { children: ReactNode; animate: boolean }) {
  const ref = useRef<HTMLDivElement>(null);
  useGSAP(
    () => {
      const el = ref.current;
      if (!el || !animate) return;
      const m = matchMotion({
        full: () => {
          gsap.fromTo(el, { opacity: 0, y: 8 }, { opacity: 1, y: 0, duration: DUR.sm, ease: EASE.out, clearProps: "transform,opacity" });
        },
        reduced: () => {
          gsap.fromTo(el, { opacity: 0 }, { opacity: 1, duration: DUR.xs, clearProps: "opacity" });
        },
      });
      return () => m.revert();
    },
    { scope: ref },
  );
  return <div ref={ref}>{children}</div>;
}

function LoadingBody() {
  return (
    <div aria-busy="true" aria-label="Loading sharing settings" className="pt-4">
      <Skeleton className="h-4 w-32" />
      {[0, 1, 2].map((i) => (
        <div key={i} className="mt-3 flex items-center gap-3">
          <Skeleton className="size-9 rounded-full" />
          <div className="flex-1">
            <Skeleton className="h-4 w-40" />
            <Skeleton className="mt-1.5 h-3 w-56 max-w-full" />
          </div>
          <Skeleton className="h-9 w-24" />
        </div>
      ))}
    </div>
  );
}

function SignedOutBody({ cfg }: { cfg: BootConfig }) {
  return (
    <div className="pt-3">
      <p className="m-0 text-[13px] text-muted">Sign in with a Google account to manage who can view or edit this board.</p>
      <Button variant="primary" icon="login" className="mt-4" href={`/?board=${encodeURIComponent(cfg.board)}`}>
        Sign in
      </Button>
    </div>
  );
}

/* ------------------------------------------------------------------ main view */

function MainBody({ cfg, meta, go }: { cfg: BootConfig; meta: BoardMetaResponse; go: (s: Step) => void }) {
  const canLeave = !!cfg.user && !!meta.role && meta.role !== "owner";
  return (
    <>
      {meta.canManage ? <TitleEditor cfg={cfg} title={meta.title} /> : null}
      <SectionLabel>People with access</SectionLabel>
      <MembersList cfg={cfg} meta={meta} />
      {meta.canManage ? <InviteByEmail cfg={cfg} /> : (
        <p className="mt-4 mb-0 text-[13px] text-muted">{meta.canShare ? "Only the board owner can change who has access." : "You have view-only access."}</p>
      )}
      {meta.canShare ? <InviteLink cfg={cfg} canManage={meta.canManage} /> : null}
      {meta.canManage ? (
        <div className="mt-6 border-t border-line pt-2">
          <SectionLabel>Danger zone</SectionLabel>
          <div className="flex items-center gap-3">
            <span className="flex-1 text-[13px] text-muted">Permanently delete this board and its history.</span>
            <Button variant="danger" icon="trash" onClick={() => go("delete")}>
              Delete board…
            </Button>
          </div>
        </div>
      ) : canLeave ? (
        <div className="mt-6 flex items-center gap-3 border-t border-line pt-4">
          <span className="flex-1 text-[13px] text-muted">Stop seeing this board in your list.</span>
          <Button icon="logout" onClick={() => go("leave")}>
            Leave board
          </Button>
        </div>
      ) : null}
    </>
  );
}

function TitleEditor({ cfg, title }: { cfg: BootConfig; title: string }) {
  const rename = useRename(cfg);
  const [draft, setDraft] = useState<string | null>(null);
  const [error, setError] = useState<string>();
  const value = draft ?? title;
  const trimmed = value.trim();
  const dirty = draft !== null && trimmed !== title;

  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (!trimmed) return setError("Title cannot be empty.");
    if (!dirty) return;
    setError(undefined);
    setDraft(null);
    rename.mutate(trimmed, { onError: () => setDraft(trimmed) });
  };

  return (
    <form onSubmit={submit} noValidate className="mt-4">
      <Field label="Board title" error={error}>
        {(p) => (
          <div className="flex gap-2">
            <Input {...p} value={value} maxLength={80} onChange={(e) => (setDraft(e.target.value), setError(undefined))} />
            <Button type="submit" disabled={!dirty} loading={rename.isPending}>
              Save
            </Button>
          </div>
        )}
      </Field>
    </form>
  );
}

function MembersList({ cfg, meta }: { cfg: BootConfig; meta: BoardMetaResponse }) {
  const listRef = useRef<HTMLDivElement>(null);
  const setRole = useSetMember(cfg);
  const remove = useRemoveMember(cfg);
  useFlipList(listRef, [meta.members.map((m) => `${m.email}:${m.role}`).join("|")]);
  const { toast, dismiss } = useToast();
  const readd = useSetMember(cfg, { quiet: true });
  const lastRemoved = useRef<{ member: Member; at: number } | null>(null);

  // The focus trap keeps keyboard users away from the Undo toast, so Ctrl/Cmd+Z undoes the last removal too.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const last = lastRemoved.current;
      const t = e.target as HTMLElement | null;
      if (!last || !(e.ctrlKey || e.metaKey) || e.shiftKey || e.key.toLowerCase() !== "z") return;
      if (t && /^(input|textarea|select)$/i.test(t.tagName)) return;
      if (Date.now() - last.at > 7000 || last.member.role === "owner") return;
      e.preventDefault();
      lastRemoved.current = null;
      dismiss(`removed-${last.member.email}`);
      readd.mutate({ email: last.member.email, role: last.member.role as EditableRole });
      toast({ message: `Restored ${last.member.email}.`, kind: "success" });
    };
    document.addEventListener("keydown", onKey, true);
    return () => document.removeEventListener("keydown", onKey, true);
  }, [dismiss, readd, toast]);

  if (!meta.members.length) return <p className="m-0 text-[13px] text-muted">Only you, so far.</p>;
  return (
    <div ref={listRef} role="list">
      {meta.members.map((m) => (
        <MemberRow
          key={m.email}
          member={m}
          you={cfg.user?.email === m.email}
          editable={meta.canManage && m.role !== "owner"}
          onRole={(role) => setRole.mutate({ email: m.email, role })}
          onRemove={() => remove.mutate(m, { onSuccess: () => (lastRemoved.current = { member: m, at: Date.now() }) })}
        />
      ))}
    </div>
  );
}

function MemberRow({ member, you, editable, onRole, onRemove }: { member: Member; you: boolean; editable: boolean; onRole: (r: EditableRole) => void; onRemove: () => void }) {
  return (
    <div role="listitem" data-flip-id={member.email} className="flex items-center gap-3 py-1.5">
      <Avatar user={member} size="lg" decorative />
      <div className="min-w-0 flex-1 leading-tight">
        <div className="truncate font-semibold">
          {member.name || member.email}
          {you ? <span className="font-normal text-muted"> (you)</span> : null}
        </div>
        {member.name ? <div className="truncate text-[12.5px] text-muted">{member.email}</div> : null}
      </div>
      {editable ? (
        <>
          <Select aria-label={`Role for ${member.email}`} value={member.role} onChange={(e) => onRole(e.target.value as EditableRole)}>
            <option value="editor">editor</option>
            <option value="viewer">viewer</option>
          </Select>
          <IconButton icon="trash" variant="danger" label={`Remove ${member.email}`} onClick={onRemove} />
        </>
      ) : (
        <RolePill role={member.role} />
      )}
    </div>
  );
}

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function InviteByEmail({ cfg }: { cfg: BootConfig }) {
  const { toast } = useToast();
  const add = useSetMember(cfg, { quiet: true, onDone: (v) => toast({ message: `Added ${v.email} as ${v.role}.`, kind: "success" }) });
  const [email, setEmail] = useState("");
  const [role, setRole] = useState<EditableRole>("viewer");
  const [error, setError] = useState<string>();
  const input = useRef<HTMLInputElement>(null);

  const submit = (e: FormEvent) => {
    e.preventDefault();
    const clean = email.trim().toLowerCase();
    if (!clean) return setError("Type an email first.");
    if (!EMAIL.test(clean)) return setError("That does not look like an email address.");
    setError(undefined);
    setEmail("");
    add.mutate({ email: clean, role }, { onError: () => setEmail(clean) });
    input.current?.focus();
  };

  return (
    <form onSubmit={submit} noValidate>
      <SectionLabel>Invite by email</SectionLabel>
      <Field label="Email address" className="[&>label]:sr-only" error={error}>
        {(p) => (
          <div className="flex gap-2">
            <Input {...p} ref={input} type="email" inputMode="email" placeholder="name@gmail.com" value={email} onChange={(e) => (setEmail(e.target.value), setError(undefined))} />
            <Select aria-label="Role" value={role} onChange={(e) => setRole(e.target.value as EditableRole)} wrapperClassName="flex-none">
              <option value="viewer">viewer</option>
              <option value="editor">editor</option>
            </Select>
            <Button type="submit" variant="primary" icon="plus" loading={add.isPending}>
              Add
            </Button>
          </div>
        )}
      </Field>
    </form>
  );
}

function InviteLink({ cfg, canManage }: { cfg: BootConfig; canManage: boolean }) {
  const { toast } = useToast();
  const create = useCreateInvite(cfg);
  const [role, setRole] = useState<EditableRole>("viewer");
  const [links, setLinks] = useState<Partial<Record<EditableRole, InviteResponse>>>({});
  const [copied, setCopied] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);

  const existing = links[role] && links[role]!.expiresAt > Date.now() ? links[role]! : undefined;
  const days = Math.max(1, Math.round(((existing?.expiresAt ?? Date.now() + 14 * 864e5) - Date.now()) / 864e5));

  const copy = async () => {
    if (create.isPending) return;
    let failed = false;
    const url: Promise<string> = existing
      ? Promise.resolve(existing.url)
      : create.mutateAsync(role).then((r) => {
          setLinks((l) => ({ ...l, [role]: r }));
          return r.url;
        });
    url.catch((e: Error) => {
      failed = true;
      toast({ message: e.message || "Could not create a link.", kind: "error" });
    });
    try {
      // Hand the clipboard a promise so Safari still counts this as the click's gesture.
      if (typeof ClipboardItem !== "undefined" && navigator.clipboard?.write) {
        await navigator.clipboard.write([new ClipboardItem({ "text/plain": url.then((t) => new Blob([t], { type: "text/plain" })) })]);
      } else {
        await navigator.clipboard.writeText(await url);
      }
      setCopied(true);
      clearTimeout(timer.current);
      timer.current = setTimeout(() => setCopied(false), 2000);
    } catch {
      if (failed) return;
      requestAnimationFrame(() => input.current?.select());
      toast({ message: "Link ready. Press Ctrl/Cmd+C to copy it." });
    }
  };

  const state = create.isPending ? "creating" : copied ? "copied" : "idle";
  return (
    <div>
      <SectionLabel>Invite link</SectionLabel>
      <div className="flex gap-2">
        <Select
          aria-label="Link role"
          value={role}
          onChange={(e) => {
            setRole(e.target.value as EditableRole);
            setCopied(false);
          }}
          wrapperClassName="flex-none"
        >
          <option value="viewer">viewer</option>
          {canManage ? <option value="editor">editor</option> : null}
        </Select>
        <Button className="flex-1" variant={copied ? "secondary" : "outline"} loading={create.isPending} icon={state === "idle" ? "copy" : undefined} onClick={copy}>
          <MorphLabel state={state} check={state === "copied"}>
            {state === "creating" ? "Creating link…" : state === "copied" ? "Copied" : "Copy link"}
          </MorphLabel>
        </Button>
      </div>
      {existing ? (
        <Input ref={input} readOnly value={existing.url} aria-label="Invite link" onFocus={(e) => e.currentTarget.select()} className={cx("mt-2 font-mono text-[12.5px] text-muted")} />
      ) : null}
      <p className="mt-2 mb-0 text-[13px] text-muted">
        Anyone with the link can join as {role}. Links expire in {days} days.
      </p>
    </div>
  );
}

/* ------------------------------------------------------------------ delete (typed board id) */

function DeletePanel({ cfg, title, onCancel }: { cfg: BootConfig; title: string; onCancel: () => void }) {
  const del = useDeleteBoard(cfg);
  const [typed, setTyped] = useState("");
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => input.current?.focus(), []);
  const ok = typed === cfg.board;
  return (
    <form
      className="pt-3"
      onSubmit={(e) => {
        e.preventDefault();
        if (ok && !del.isPending) del.mutate(typed);
      }}
    >
      <p className="m-0 text-[13px] text-muted">
        This permanently deletes “{title}”, its history and everyone’s access. It cannot be undone.
      </p>
      <Field
        label={`Type ${cfg.board} to confirm`}
        className="mt-4 [&>label]:font-normal [&>label]:text-muted"
        error={del.isError && !del.isPending ? del.error.message : undefined}
      >
        {(p) => <Input {...p} ref={input} value={typed} onChange={(e) => setTyped(e.target.value)} className="font-mono" />}
      </Field>
      <div className="mt-4 flex justify-end gap-2">
        <Button onClick={onCancel}>Cancel</Button>
        <Button type="submit" variant="danger" icon="trash" disabled={!ok} loading={del.isPending}>
          Delete forever
        </Button>
      </div>
    </form>
  );
}
