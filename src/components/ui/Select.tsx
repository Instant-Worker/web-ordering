"use client";

import * as RadixSelect from "@radix-ui/react-select";
import { Check, ChevronDown } from "lucide-react";
import { useState } from "react";

/** `disabled` greys the item out; put the reason in the label, in brackets: "Antar (belum aktif)". */
export type SelectOption = { value: string; label: string; disabled?: boolean };

// Radix refuses an empty item value, so "no choice" travels as this and is mapped back for the caller.
const NONE = "\u0000none"; // A form post with a `name` would submit this for the empty choice: map it before the first caller does.

/*
 * The shared select (ADR-118): Radix gives the behaviour (keyboard, typeahead, names, focus), our own CSS
 * gives the look. The list opens inside the nearest `[data-ui-scope]`, so a service keeps its own colour
 * variables (Counter's `--c-*`, a merchant's `--brand-*`); outside one it opens on the page.
 * Classes come from the caller: `className` for the field, `contentClassName` and `itemClassName` for the list.
 */
export function Select({
  value,
  onValueChange,
  options,
  className,
  contentClassName,
  itemClassName,
  id,
  name,
  disabled,
  placeholder,
  invalid,
  "aria-label": ariaLabel,
  "aria-labelledby": ariaLabelledBy,
}: {
  value: string;
  onValueChange: (value: string) => void;
  options: readonly SelectOption[];
  className?: string;
  contentClassName?: string;
  itemClassName?: string;
  id?: string;
  name?: string;
  disabled?: boolean;
  /** Shown while `value` matches no option. */
  placeholder?: string;
  invalid?: boolean;
  "aria-label"?: string;
  "aria-labelledby"?: string;
}) {
  const [scope, setScope] = useState<HTMLElement | null>(null);
  const toRadix = (v: string) => (v === "" ? NONE : v);
  return (
    <RadixSelect.Root value={toRadix(value)} onValueChange={(v) => onValueChange(v === NONE ? "" : v)} name={name} disabled={disabled}>
      <RadixSelect.Trigger
        id={id}
        className={className}
        aria-label={ariaLabel}
        aria-invalid={invalid || undefined}
        aria-labelledby={ariaLabelledBy}
        ref={(node) => {
          const found = node?.closest<HTMLElement>("[data-ui-scope]") ?? null;
          if (found !== scope) setScope(found);
        }}
      >
        <RadixSelect.Value placeholder={placeholder} />
        <RadixSelect.Icon asChild>
          <ChevronDown size={18} aria-hidden="true" />
        </RadixSelect.Icon>
      </RadixSelect.Trigger>
      <RadixSelect.Portal container={scope}>
        <RadixSelect.Content className={contentClassName} position="popper" sideOffset={6}>
          <RadixSelect.Viewport>
            {options.map((option) => (
              <RadixSelect.Item key={option.value} value={toRadix(option.value)} disabled={option.disabled} className={itemClassName}>
                <RadixSelect.ItemText>{option.label}</RadixSelect.ItemText>
                <RadixSelect.ItemIndicator>
                  <Check size={18} aria-hidden="true" />
                </RadixSelect.ItemIndicator>
              </RadixSelect.Item>
            ))}
          </RadixSelect.Viewport>
        </RadixSelect.Content>
      </RadixSelect.Portal>
    </RadixSelect.Root>
  );
}
