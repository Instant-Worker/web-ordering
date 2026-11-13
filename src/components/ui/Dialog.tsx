"use client";

import * as RadixDialog from "@radix-ui/react-dialog";
import { useState, type ReactNode } from "react";

/*
 * The shared modal (ADR-118): Radix gives the behaviour (focus moves in, stays inside and returns to the
 * opener; Escape and a tap outside close; the page behind is inert), Servana's own CSS gives the look. The
 * caller passes its own classes, so colours come from `--brand-*` and timings from `--motion-*` as before.
 * Render a `DialogTitle` inside: it names the dialog. It is mounted only while open. Without a portal it keeps the caller's CSS scope (e.g. `.counter`).
 */
export function Dialog({
  onClose,
  scrimClassName,
  className,
  children,
}: {
  onClose: () => void;
  scrimClassName?: string;
  className?: string;
  children?: ReactNode;
}) {
  // No Radix trigger here (the caller decides when to mount), so remember the opener ourselves.
  const [opener] = useState(() => (typeof document === "undefined" ? null : (document.activeElement as HTMLElement | null)));
  return (
    <RadixDialog.Root open onOpenChange={(open) => !open && onClose()}>
      <RadixDialog.Overlay className={scrimClassName}>
        <RadixDialog.Content
          className={className}
          aria-describedby={undefined}
          onCloseAutoFocus={(event) => {
            event.preventDefault();
            opener?.focus?.();
          }}
          onOpenAutoFocus={(event) => {
            // A field marked data-autofocus wins; otherwise the first control after the close button.
            const node = event.currentTarget as HTMLElement;
            const list = Array.from(
              node.querySelectorAll<HTMLElement>("button:not(:disabled), input:not(:disabled), textarea, select, [tabindex]:not([tabindex='-1'])"),
            );
            const target = node.querySelector<HTMLElement>("[data-autofocus]") ?? list[1] ?? list[0];
            if (target) {
              event.preventDefault();
              target.focus();
            }
          }}
        >
          {children}
        </RadixDialog.Content>
      </RadixDialog.Overlay>
    </RadixDialog.Root>
  );
}

export const DialogTitle = RadixDialog.Title;
