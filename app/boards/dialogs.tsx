import { useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import type { BoardSummary } from "../../shared/api";
import { Button } from "../ui/Button";
import { Dialog } from "../ui/Dialog";
import { Field, Input } from "../ui/Input";
import { useCreateBoard, useDeleteBoard, useRenameBoard, ApiError } from "./api";
import { ID_RULE, idProblem, slugify } from "./slug";

interface Common {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  originRef?: React.RefObject<HTMLElement | null>;
}

const Actions = ({ children }: { children: React.ReactNode }) => <div className="mt-5 flex justify-end gap-2">{children}</div>;

/* ------------------------------------------------------------------ create */

export function CreateBoardDialog({
  open,
  onOpenChange,
  originRef,
  existing,
  owned,
  cap,
  onCreated,
}: Common & { existing: readonly string[]; owned: number; cap: number; onCreated: (b: { name: string; title: string }) => void }) {
  const create = useCreateBoard();
  const titleRef = useRef<HTMLInputElement>(null);
  const [title, setTitle] = useState("");
  const [id, setId] = useState("");
  const [idTouched, setIdTouched] = useState(false);
  const [serverError, setServerError] = useState<string | null>(null);
  const full = Number.isFinite(cap) && cap > 0 && owned >= cap;

  useEffect(() => {
    if (open) {
      setTitle("");
      setId("");
      setIdTouched(false);
      setServerError(null);
      create.reset();
    }
    // reset only when it (re)opens
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  const problem = id ? idProblem(id, existing) : null;
  const idError = problem ?? serverError;
  const canSubmit = !full && !!id && !problem && !create.isPending;

  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (!canSubmit) return;
    setServerError(null);
    const name = id;
    const t = title.trim() || name;
    create.mutate(
      { name, title: t },
      {
        onSuccess: () => {
          onOpenChange(false);
          onCreated({ name, title: t });
        },
        onError: (err) => setServerError(err instanceof ApiError ? err.message : "Could not create the board."),
      },
    );
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange} title="New board" originRef={originRef} initialFocusRef={titleRef} size="md">
      <form onSubmit={submit} noValidate className="pt-3">
        {full ? (
          <p role="alert" className="mt-0 mb-3 rounded-md border border-danger/40 bg-danger/10 px-3 py-2 text-[13px] text-danger">
            You have reached the board limit ({cap}). Delete a board to free a slot.
          </p>
        ) : (
          <p className="mt-0 mb-3 text-[13px] text-muted">
            You own {owned} of {cap} boards.
          </p>
        )}
        <div className="flex flex-col gap-3.5">
          <Field label="Title" hint="Optional. Shown on the card.">
            {(p) => (
              <Input
                {...p}
                ref={titleRef}
                value={title}
                maxLength={80}
                disabled={full}
                placeholder="My plan"
                onChange={(e) => {
                  setTitle(e.target.value);
                  if (!idTouched) setId(slugify(e.target.value));
                  setServerError(null);
                }}
              />
            )}
          </Field>
          <Field label="Board id" hint={idError ? undefined : "Used in the link. Filled in from the title."} error={idError}>
            {(p) => (
              <div className="relative">
                <span aria-hidden="true" className="pointer-events-none absolute top-1/2 left-2.5 -translate-y-1/2 font-mono text-sm text-muted">
                  /
                </span>
                <Input
                  {...p}
                  value={id}
                  maxLength={32}
                  disabled={full}
                  spellCheck={false}
                  autoCapitalize="none"
                  className="pl-6 font-mono"
                  onChange={(e) => {
                    setIdTouched(true);
                    setId(e.target.value.toLowerCase());
                    setServerError(null);
                  }}
                />
              </div>
            )}
          </Field>
        </div>
        <Actions>
          <Button onClick={() => onOpenChange(false)}>Cancel</Button>
          <Button type="submit" variant="primary" icon="plus" loading={create.isPending} disabled={!canSubmit && !create.isPending}>
            Create board
          </Button>
        </Actions>
      </form>
    </Dialog>
  );
}

/* ------------------------------------------------------------------ rename */

export function RenameBoardDialog({ board, open, onOpenChange, originRef }: Common & { board: BoardSummary | null }) {
  const rename = useRenameBoard();
  const ref = useRef<HTMLInputElement>(null);
  const [title, setTitle] = useState("");
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (open && board) {
      setTitle(board.title || board.name);
      setError(null);
    }
  }, [open, board]);

  const trimmed = title.trim();
  const changed = !!board && trimmed !== (board.title || board.name);
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (!board || !trimmed || !changed || rename.isPending) return;
    rename.mutate(
      { name: board.name, title: trimmed },
      { onSuccess: () => onOpenChange(false), onError: (err) => setError(err instanceof ApiError ? err.message : "Could not rename.") },
    );
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange} title="Rename board" originRef={originRef} initialFocusRef={ref} size="sm">
      <form onSubmit={submit} noValidate className="pt-3">
        <Field label="Title" error={error}>
          {(p) => (
            <Input
              {...p}
              ref={ref}
              value={title}
              maxLength={80}
              onFocus={(e) => e.currentTarget.select()}
              onChange={(e) => {
                setTitle(e.target.value);
                setError(null);
              }}
            />
          )}
        </Field>
        {board ? <p className="mt-2 mb-0 font-mono text-[12.5px] text-muted">/{board.name} stays the same.</p> : null}
        <Actions>
          <Button onClick={() => onOpenChange(false)}>Cancel</Button>
          <Button type="submit" variant="primary" loading={rename.isPending} disabled={(!trimmed || !changed) && !rename.isPending}>
            Save
          </Button>
        </Actions>
      </form>
    </Dialog>
  );
}

/* ------------------------------------------------------------------ delete */

/** The server only deletes when `confirm` equals the board id, so the button stays off until it does. */
export function DeleteBoardDialog({ board, open, onOpenChange, originRef }: Common & { board: BoardSummary | null }) {
  const del = useDeleteBoard();
  const ref = useRef<HTMLInputElement>(null);
  const [typed, setTyped] = useState("");
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (open) {
      setTyped("");
      setError(null);
      del.reset();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, board?.name]);

  const match = useMemo(() => !!board && typed === board.name, [board, typed]);
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (!board || !match || del.isPending) return;
    del.mutate(
      { name: board.name, confirm: typed },
      { onSuccess: () => onOpenChange(false), onError: (err) => setError(err instanceof ApiError ? err.message : "Could not delete the board.") },
    );
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange} title="Delete this board?" originRef={originRef} initialFocusRef={ref} size="sm" role="alertdialog">
      <form onSubmit={submit} noValidate className="pt-3">
        <p className="mt-0 mb-3 text-[13px] text-muted">
          This permanently deletes <b className="text-ink">{board?.title || board?.name}</b>, its drawing and its history for everyone. It cannot be undone.
        </p>
        <Field label={`Type ${board?.name ?? "the board id"} to confirm`} error={error}>
          {(p) => (
            <Input
              {...p}
              ref={ref}
              value={typed}
              spellCheck={false}
              autoCapitalize="none"
              className="font-mono"
              onChange={(e) => {
                setTyped(e.target.value);
                setError(null);
              }}
            />
          )}
        </Field>
        <Actions>
          <Button onClick={() => onOpenChange(false)}>Cancel</Button>
          <Button type="submit" variant="danger" icon="trash" loading={del.isPending} disabled={!match && !del.isPending}>
            Delete board
          </Button>
        </Actions>
      </form>
    </Dialog>
  );
}

export { ID_RULE };
