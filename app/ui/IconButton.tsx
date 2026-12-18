import { forwardRef, type ButtonHTMLAttributes } from "react";
import { cx, focusRing } from "./cx";
import { Icon, type IconName } from "./Icon";

interface IconButtonProps extends Omit<ButtonHTMLAttributes<HTMLButtonElement>, "children"> {
  icon: IconName;
  /** Required: names the action for screen readers and the tooltip. */
  label: string;
  variant?: "ghost" | "danger";
  size?: "md" | "sm";
}

export const IconButton = forwardRef<HTMLButtonElement, IconButtonProps>(function IconButton(
  { icon, label, variant = "ghost", size = "md", className, type = "button", ...rest },
  ref,
) {
  return (
    <button
      ref={ref}
      type={type}
      aria-label={label}
      title={label}
      className={cx(
        "inline-flex flex-none cursor-pointer items-center justify-center rounded-md text-muted transition-colors duration-100",
        "hover:bg-surface-high disabled:cursor-default disabled:opacity-55",
        variant === "danger" ? "hover:text-danger" : "hover:text-ink",
        size === "md" ? "size-9 max-narrow:size-11" : "size-8 max-narrow:size-10",
        focusRing,
        className,
      )}
      {...rest}
    >
      <Icon name={icon} />
    </button>
  );
});
