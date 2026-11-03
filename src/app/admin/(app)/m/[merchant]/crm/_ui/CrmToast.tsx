"use client";

import { createPortal } from "react-dom";
import { useSyncExternalStore, type ReactNode } from "react";

const subscribe = () => () => {};

/**
 * The undo toast of CRM actions (#724). It is drawn straight under <body>: inside the page, some ancestor
 * (the content column, a revealed card) becomes the containing block of `position: fixed`, so on a tablet or
 * desktop the toast sat 900 px wide off the right edge and "Batalkan" could not be reached.
 */
export function CrmToast({ children, className = "crm-starter-toast" }: { children: ReactNode; className?: string }) {
  const mounted = useSyncExternalStore(subscribe, () => true, () => false);
  if (!mounted) return null;
  return createPortal(
    <div className={className} role="status" aria-live="polite">
      {children}
    </div>,
    document.body,
  );
}
