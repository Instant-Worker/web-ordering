"use client";

import * as RadixDialog from "@radix-ui/react-dialog";
import { useState, type ReactNode, type RefObject } from "react";

/*
 * The shared modal (ADR-118): Radix gives the behaviour (focus moves in, stays inside and returns to the
 * opener; Escape and a tap outside close; the page behind is inert), Servana's own CSS gives the look. The
 * caller passes its own classes, so colours come from `--brand-*` and timings from `--motion-*` as before.
 * Render a `DialogTitle` inside: it names the dialog. It is mounted only while open. By default it renders in
 * place, so it keeps the caller's CSS scope (e.g. `.counter`); `container` portals it into another element
 * (the merchant's canvas, for guests). A caller that plays an exit animation keeps the dialog mounted and
 * switches classes; Escape and a tap outside call `onClose`.
 */
export function Dialog({
  onClose,
  scrimClassName,
  className,
  children,
  container,
  role = "dialog",
  describedBy,
  initialFocus,
}: {
  onClose: () => void;
  scrimClassName?: string;
  className?: string;
  children?: ReactNode;
  /** Render the dialog inside this element instead of in place. */
  container?: HTMLElement | null;
  /** "alertdialog" for a confirmation that asks for an answer. */
  role?: "dialog" | "alertdialog";
  /** Id of the text that describes the dialog. */
  describedBy?: string;
  /** The control that takes focus first. Without it: a `[data-autofocus]` field, else the first control after the close button. */
  initialFocus?: RefObject<HTMLElement | null>;
}) {
  // No Radix trigger here (the caller decides when to mount), so remember the opener ourselves.
  const [opener] = useState(() => (typeof document === "undefined" ? null : (document.activeElement as HTMLElement | null)));
  const panel = (
      <RadixDialog.Overlay className={scrimClassName}>
        <RadixDialog.Content
          className={className}
          role={role}
          aria-describedby={describedBy}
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
            const target = initialFocus?.current ?? node.querySelector<HTMLElement>("[data-autofocus]") ?? list[1] ?? list[0];
            if (target) {
              event.preventDefault();
              target.focus();
            }
          }}
        >
          {children}
        </RadixDialog.Content>
      </RadixDialog.Overlay>
  );
  return (
    <RadixDialog.Root open onOpenChange={(open) => !open && onClose()}>
      {container ? <RadixDialog.Portal container={container}>{panel}</RadixDialog.Portal> : panel}
    </RadixDialog.Root>
  );
}

export const DialogTitle = RadixDialog.Title;
