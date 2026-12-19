import { forwardRef, type AnchorHTMLAttributes, type ButtonHTMLAttributes, type ReactNode } from "react";
import { cx, focusRing } from "./cx";
import { Icon, Spinner, type IconName } from "./Icon";

export type ButtonVariant = "primary" | "secondary" | "outline" | "danger" | "ghost";

const VARIANT: Record<ButtonVariant, string> = {
  primary: "bg-primary text-on-primary hover:bg-primary-hover active:bg-primary-active",
  secondary: "bg-surface-low text-ink hover:bg-surface-high active:bg-primary-light",
  outline: "border border-primary text-accent-ink bg-transparent hover:bg-surface-high active:bg-primary-light",
  danger: "bg-danger text-on-danger hover:bg-danger-hover",
  ghost: "bg-transparent text-ink hover:bg-surface-high active:bg-primary-light",
};

const SIZE = {
  md: "h-9 px-3.5 text-sm max-narrow:h-11",
  sm: "h-8 px-2.5 text-[13px] max-narrow:h-10",
} as const;

export const buttonClass = (variant: ButtonVariant = "secondary", size: keyof typeof SIZE = "md") =>
  cx(
    "inline-flex flex-none select-none items-center justify-center gap-1.5 whitespace-nowrap rounded-md font-semibold no-underline transition-colors duration-100",
    "cursor-pointer disabled:cursor-default disabled:opacity-55 aria-disabled:cursor-progress",
    focusRing,
    SIZE[size],
    VARIANT[variant],
  );

interface CommonProps {
  variant?: ButtonVariant;
  size?: keyof typeof SIZE;
  icon?: IconName;
  /** Shows a spinner and ignores clicks, but keeps focus (no disabled attribute). */
  loading?: boolean;
  children?: ReactNode;
}

export type ButtonProps = CommonProps &
  Omit<ButtonHTMLAttributes<HTMLButtonElement>, keyof CommonProps> & { href?: undefined };
export type LinkButtonProps = CommonProps &
  Omit<AnchorHTMLAttributes<HTMLAnchorElement>, keyof CommonProps> & { href: string };

/** Renders an <a> when `href` is given, a <button> otherwise. */
export const Button = forwardRef<HTMLButtonElement | HTMLAnchorElement, ButtonProps | LinkButtonProps>(function Button(
  { variant = "secondary", size = "md", icon, loading, children, className, ...rest },
  ref,
) {
  const content = (
    <>
      {loading ? <Spinner /> : icon ? <Icon name={icon} /> : null}
      {children}
    </>
  );
  const cls = cx(buttonClass(variant, size), className);
  if ("href" in rest && rest.href !== undefined) {
    return (
      <a ref={ref as React.Ref<HTMLAnchorElement>} className={cls} {...(rest as AnchorHTMLAttributes<HTMLAnchorElement>)}>
        {content}
      </a>
    );
  }
  const { onClick, type = "button", ...btn } = rest as ButtonHTMLAttributes<HTMLButtonElement>;
  return (
    <button
      ref={ref as React.Ref<HTMLButtonElement>}
      type={type}
      className={cls}
      aria-disabled={loading || undefined}
      aria-busy={loading || undefined}
      onClick={loading ? undefined : onClick}
      {...btn}
    >
      {content}
    </button>
  );
});
