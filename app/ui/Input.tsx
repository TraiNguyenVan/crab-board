import { forwardRef, useId, type InputHTMLAttributes, type ReactNode, type SelectHTMLAttributes } from "react";
import { cx, focusRing } from "./cx";
import { Icon } from "./Icon";

const control =
  "h-9 min-w-0 rounded-md border bg-input px-2.5 text-sm text-ink transition-colors duration-100 placeholder:text-muted max-narrow:h-11 " +
  "disabled:cursor-default disabled:opacity-55";
const border = (invalid?: boolean) => (invalid ? "border-danger" : "border-input-line hover:border-primary");

interface InputProps extends InputHTMLAttributes<HTMLInputElement> {
  invalid?: boolean;
}

export const Input = forwardRef<HTMLInputElement, InputProps>(function Input({ invalid, className, ...rest }, ref) {
  return (
    <input
      ref={ref}
      aria-invalid={invalid || undefined}
      autoComplete="off"
      className={cx(control, border(invalid), focusRing, "w-full", className)}
      {...rest}
    />
  );
});

interface SelectProps extends SelectHTMLAttributes<HTMLSelectElement> {
  invalid?: boolean;
  wrapperClassName?: string;
}

/** Native <select> (best on touch, free keyboard support) with the Excalidraw chevron. */
export const Select = forwardRef<HTMLSelectElement, SelectProps>(function Select(
  { invalid, className, wrapperClassName, children, ...rest },
  ref,
) {
  return (
    <span className={cx("relative inline-flex", wrapperClassName)}>
      <select
        ref={ref}
        aria-invalid={invalid || undefined}
        className={cx(control, border(invalid), focusRing, "w-full cursor-pointer appearance-none pr-8 capitalize", className)}
        {...rest}
      >
        {children}
      </select>
      <Icon name="chevronDown" size={14} className="pointer-events-none absolute top-1/2 right-2.5 -translate-y-1/2 text-muted" />
    </span>
  );
});

interface FieldProps {
  label: string;
  hint?: ReactNode;
  error?: ReactNode;
  className?: string;
  children: (props: { id: string; "aria-describedby"?: string; invalid: boolean }) => ReactNode;
}

/** Label + control + hint/error wiring. `<Field label="Email">{(p) => <Input {...p} />}</Field>` */
export function Field({ label, hint, error, className, children }: FieldProps) {
  const id = useId();
  const noteId = `${id}-note`;
  const note = error ?? hint;
  return (
    <div className={cx("flex flex-col gap-1.5", className)}>
      <label htmlFor={id} className="text-[13px] font-semibold text-ink">
        {label}
      </label>
      {children({ id, "aria-describedby": note ? noteId : undefined, invalid: !!error })}
      {note ? (
        <p id={noteId} role={error ? "alert" : undefined} className={cx("m-0 text-[13px]", error ? "text-danger" : "text-muted")}>
          {note}
        </p>
      ) : null}
    </div>
  );
}

/** Small uppercase section label, as in Excalidraw's dialogs. */
export function SectionLabel({ children, className }: { children: ReactNode; className?: string }) {
  return <div className={cx("mt-5 mb-2 text-xs leading-tight font-semibold tracking-[0.06em] text-muted uppercase", className)}>{children}</div>;
}

export function Skeleton({ className }: { className?: string }) {
  return <div aria-hidden="true" className={cx("animate-pulse rounded-md bg-surface-high motion-reduce:animate-none", className)} />;
}
