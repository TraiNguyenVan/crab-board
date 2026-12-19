import * as RadixTabs from "@radix-ui/react-tabs";
import { createContext, useContext, useRef, useState, type ComponentPropsWithoutRef } from "react";
import { useFlipList } from "../motion";
import { cx, focusRing } from "./cx";

const ValueContext = createContext<string | undefined>(undefined);

type TabsProps = Omit<ComponentPropsWithoutRef<typeof RadixTabs.Root>, "value" | "defaultValue" | "onValueChange"> & {
  value?: string;
  defaultValue?: string;
  onValueChange?: (value: string) => void;
};

/** Radix tabs (arrow keys, roving focus) in a segmented style; the active pill glides between tabs. */
export function Tabs({ value, defaultValue, onValueChange, children, ...rest }: TabsProps) {
  const [inner, setInner] = useState(defaultValue ?? "");
  const current = value ?? inner;
  return (
    <ValueContext.Provider value={current}>
      <RadixTabs.Root
        value={current}
        onValueChange={(v) => {
          setInner(v);
          onValueChange?.(v);
        }}
        {...rest}
      >
        {children}
      </RadixTabs.Root>
    </ValueContext.Provider>
  );
}

export function TabsList({ className, ...rest }: ComponentPropsWithoutRef<typeof RadixTabs.List>) {
  const ref = useRef<HTMLDivElement>(null);
  const value = useContext(ValueContext);
  useFlipList(ref, [value], { selector: "[data-flip-id]", enter: false, scale: true });
  return <RadixTabs.List ref={ref} className={cx("inline-flex gap-0.5 rounded-md bg-surface-low p-0.5", className)} {...rest} />;
}

export function TabsTrigger({ className, children, value, ...rest }: ComponentPropsWithoutRef<typeof RadixTabs.Trigger>) {
  const active = useContext(ValueContext) === value;
  return (
    <RadixTabs.Trigger
      value={value}
      className={cx(
        "relative h-8 cursor-pointer rounded-sm px-3 text-[13px] font-semibold transition-colors duration-100 max-narrow:h-10",
        "disabled:cursor-default disabled:opacity-55",
        active ? "text-ink" : "text-muted hover:text-ink",
        focusRing,
        className,
      )}
      {...rest}
    >
      {active ? <span data-flip-id="tab-pill" aria-hidden="true" className="absolute inset-0 rounded-sm bg-island shadow-island" /> : null}
      <span className="relative">{children}</span>
    </RadixTabs.Trigger>
  );
}

export function TabsContent({ className, ...rest }: ComponentPropsWithoutRef<typeof RadixTabs.Content>) {
  return <RadixTabs.Content className={cx("mt-3 outline-none", focusRing, className)} {...rest} />;
}
