"use client";

import { useEffect, useId, useRef, type ReactNode } from "react";
import { IconClose } from "./icons";

/*
 * A modal sheet: centred on a till, sliding up from the bottom on a handheld. Focus moves in when it
 * opens, stays inside while it is open, and goes back to where it was when it closes; Escape closes it.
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
  const titleId = useId();
  const ref = useRef<HTMLDivElement>(null);
  const closeRef = useRef(onClose);
  useEffect(() => {
    closeRef.current = onClose;
  });

  useEffect(() => {
    const previous = document.activeElement as HTMLElement | null;
    const node = ref.current;
    const focusables = () =>
      Array.from(node?.querySelectorAll<HTMLElement>('button:not(:disabled), input:not(:disabled), textarea, select, [tabindex]:not([tabindex="-1"])') ?? []);
    (node?.querySelector<HTMLElement>("[data-autofocus]") ?? focusables()[1] ?? focusables()[0])?.focus();
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.stopPropagation();
        closeRef.current();
      } else if (event.key === "Tab") {
        const list = focusables();
        if (!list.length) return;
        const first = list[0];
        const last = list[list.length - 1];
        if (event.shiftKey && document.activeElement === first) {
          event.preventDefault();
          last.focus();
        } else if (!event.shiftKey && document.activeElement === last) {
          event.preventDefault();
          first.focus();
        }
      }
    };
    node?.addEventListener("keydown", onKey);
    return () => {
      node?.removeEventListener("keydown", onKey);
      previous?.focus?.();
    };
  }, []);

  return (
    <div className={`c-scrim${side ? " c-scrim-side" : ""}`} onMouseDown={(event) => event.target === event.currentTarget && onClose()}>
      <div ref={ref} className={`c-sheet${wide ? " c-sheet-wide" : ""}${side ? " c-sheet-side" : ""}`} role="dialog" aria-modal="true" aria-labelledby={titleId}>
        <div className="c-sheet-head">
          <h2 id={titleId}>{title}</h2>
          <button type="button" className="c-icon-btn" onClick={onClose} aria-label="Tutup">
            <IconClose width={22} height={22} />
          </button>
        </div>
        <div className="c-sheet-body">{children}</div>
        {footer ? <div className="c-sheet-foot">{footer}</div> : null}
      </div>
    </div>
  );
}
