import * as DropdownMenu from "@radix-ui/react-dropdown-menu";
import { useState, type ComponentPropsWithoutRef, type ReactNode } from "react";
import { DUR, EASE, gsap, matchMotion, useGSAP } from "../motion";
import { cx } from "./cx";
import { Icon, type IconName } from "./Icon";
import { useThemeClass } from "./theme";

export const Menu = DropdownMenu.Root;
export const MenuTrigger = DropdownMenu.Trigger;

interface MenuContentProps extends Omit<ComponentPropsWithoutRef<typeof DropdownMenu.Content>, "className"> {
  className?: string;
}

/**
 * Account-style menu panel: arrow keys, type-ahead, Escape and focus return come from
 * Radix. Opens with a quick scale/fade from the trigger; closing is instant on purpose.
 */
export function MenuContent({ className, children, sideOffset = 8, align = "end", collisionPadding = 12, ...rest }: MenuContentProps) {
  const [el, setEl] = useState<HTMLDivElement | null>(null);
  const themeClass = useThemeClass();

  useGSAP(
    () => {
      if (!el) return;
      const m = matchMotion({
        full: () => {
          gsap.fromTo(el, { scale: 0.96, opacity: 0 }, { scale: 1, opacity: 1, duration: DUR.sm, ease: EASE.out, clearProps: "transform,opacity" });
        },
        reduced: () => {
          gsap.fromTo(el, { opacity: 0 }, { opacity: 1, duration: DUR.xs, clearProps: "opacity" });
        },
      });
      return () => m.revert();
    },
    { dependencies: [el] },
  );

  return (
    <DropdownMenu.Portal>
      <DropdownMenu.Content
        ref={setEl}
        sideOffset={sideOffset}
        align={align}
        collisionPadding={collisionPadding}
        // Keep keystrokes away from Excalidraw's document-level shortcuts.
        onKeyDown={(e) => e.stopPropagation()}
        className={cx(
          themeClass,
          "z-[90] origin-(--radix-dropdown-menu-content-transform-origin) w-[min(16.5rem,calc(100vw-1.5rem))] rounded-md bg-island p-2 font-sans text-sm text-ink shadow-island outline-none",
          className,
        )}
        {...rest}
      >
        {children}
      </DropdownMenu.Content>
    </DropdownMenu.Portal>
  );
}

interface MenuItemProps extends Omit<ComponentPropsWithoutRef<typeof DropdownMenu.Item>, "className"> {
  icon?: IconName;
  danger?: boolean;
  children: ReactNode;
}

export function MenuItem({ icon, danger, children, asChild, ...rest }: MenuItemProps) {
  const cls = cx(
    "flex h-8 w-full cursor-pointer items-center gap-2.5 rounded-md px-2 text-left text-sm font-medium no-underline outline-none max-narrow:h-11",
    "data-[highlighted]:bg-surface-high data-[disabled]:cursor-default data-[disabled]:opacity-55",
    "focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-primary",
    danger ? "text-danger" : "text-ink",
  );
  if (asChild) {
    // The child is the real element (e.g. <a href>); the icon is rendered by the caller's markup.
    return (
      <DropdownMenu.Item asChild className={cls} {...rest}>
        {children}
      </DropdownMenu.Item>
    );
  }
  return (
    <DropdownMenu.Item className={cls} {...rest}>
      {icon ? <Icon name={icon} /> : null}
      <span>{children}</span>
    </DropdownMenu.Item>
  );
}

/** A menu item that is a link. */
export function MenuLink({ icon, href, children, ...rest }: { icon?: IconName; href: string; children: ReactNode } & Omit<ComponentPropsWithoutRef<"a">, "className" | "children" | "href">) {
  return (
    <MenuItem asChild>
      <a href={href} {...rest}>
        {icon ? <Icon name={icon} /> : null}
        <span>{children}</span>
      </a>
    </MenuItem>
  );
}

export function MenuSeparator() {
  return <DropdownMenu.Separator className="-mx-2 my-1 h-px bg-line" />;
}
