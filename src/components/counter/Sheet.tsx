"use client";

import type { ReactNode } from "react";
import { Dialog, DialogTitle } from "@/components/ui/Dialog";
import { IconClose } from "./icons";

/*
 * A modal sheet: centred on a till, sliding up from the bottom on a handheld. Focus handling, Escape and a
 * tap on the scrim come from the shared Dialog (Radix, ADR-118).
 */
export function Sheet({
  title,
  onClose,
  children,
  footer,
  wide = false,
  side = false,
}: {
  title: string;
  onClose: () => void;
  children: ReactNode;
  footer?: ReactNode;
  wide?: boolean;
  /** On a till, a panel docked on the right next to what opened it; a bottom sheet on a phone. */
  side?: boolean;
}) {
  return (
    <Dialog
      onClose={onClose}
      scrimClassName={`c-scrim${side ? " c-scrim-side" : ""}`}
      className={`c-sheet${wide ? " c-sheet-wide" : ""}${side ? " c-sheet-side" : ""}`}
    >
      <div className="c-sheet-head">
        <DialogTitle asChild>
          <h2>{title}</h2>
        </DialogTitle>
        <button type="button" className="c-icon-btn" onClick={onClose} aria-label="Tutup">
          <IconClose width={22} height={22} />
        </button>
      </div>
      <div className="c-sheet-body">{children}</div>
      {footer ? <div className="c-sheet-foot">{footer}</div> : null}
    </Dialog>
  );
}
