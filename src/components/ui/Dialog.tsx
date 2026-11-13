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
  outside,
  container,
  role = "dialog",
  describedBy,
  labelledBy,
  initialFocus,
  onEscapeKeyDown,
  ariaHidden,
  returnFocus,
}: {
  onClose: () => void;
  scrimClassName?: string;
  className?: string;
  children?: ReactNode;
  /** Rendered beside the panel, inside the backdrop: a second dialog that opens on top (it must not sit inside an animated panel, which would pin it). */
  outside?: ReactNode;
  /** Render the dialog inside this element instead of in place. */
  container?: HTMLElement | null;
  /** "alertdialog" for a confirmation that asks for an answer. */
  role?: "dialog" | "alertdialog";
  /** Id of the text that describes the dialog. */
  describedBy?: string;
  /** Ids (space separated) of the text that names the dialog, when it is not a `DialogTitle` child. */
  labelledBy?: string;
  /** Called on Escape before the dialog closes; `event.preventDefault()` keeps it open (a step that goes back first). */
  onEscapeKeyDown?: (event: KeyboardEvent) => void;
  /** The control that takes focus first. Without it: a `[data-autofocus]` field, else the first control after the close button. */
  initialFocus?: RefObject<HTMLElement | null>;
  /** True while another dialog sits on top of this one: the lower panel is hidden from screen readers. */
  ariaHidden?: boolean;
  /** Where focus goes on close when the opener was not focused (a tap on some browsers does not focus a button). */
  returnFocus?: RefObject<HTMLElement | null>;
}) {
  // No Radix trigger here (the caller decides when to mount), so remember the opener ourselves.
  const [opener] = useState(() => (typeof document === "undefined" ? null : (document.activeElement as HTMLElement | null)));
  const panel = (
      <RadixDialog.Overlay className={scrimClassName}>
        <RadixDialog.Content
          className={className}
          role={role}
          aria-modal="true"
          aria-hidden={ariaHidden ? true : undefined}
          aria-describedby={describedBy}
          {...(labelledBy ? { "aria-labelledby": labelledBy } : {})}
          onEscapeKeyDown={onEscapeKeyDown}
          onCloseAutoFocus={(event) => {
            event.preventDefault();
            const target = returnFocus?.current ?? opener;
            if (target?.isConnected && target !== document.body) target.focus?.();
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
          {/* Radix looks for its own title and complains in development when there is none; the real name is `labelledBy`. */}
          {labelledBy ? <RadixDialog.Title hidden /> : null}
          {children}
        </RadixDialog.Content>
        {outside}
      </RadixDialog.Overlay>
  );
  return (
    <RadixDialog.Root open onOpenChange={(open) => !open && onClose()}>
      {container ? <RadixDialog.Portal container={container}>{panel}</RadixDialog.Portal> : panel}
    </RadixDialog.Root>
  );
}

export const DialogTitle = RadixDialog.Title;
