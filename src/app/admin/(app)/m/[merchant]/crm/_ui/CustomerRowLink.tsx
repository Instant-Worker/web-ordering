"use client";

import type { MouseEvent, ReactNode } from "react";
import { useEffect, useRef } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { CUSTOMER_PANEL_MEDIA } from "../_lib/customer-links";

/**
 * A row of Daftar pelanggan (#544 point 11, design crm-d2). On a wide screen a plain click opens the
 * customer in the panel beside the list; on a phone, or with a modifier key to open a new tab, it is
 * an ordinary link to the customer's own page.
 */
/**
 * Set by a row's click, read once by the panel heading: the heading takes focus when a customer is
 * opened from the list, not when a bookmark or a shared link loads the page (review of #559).
 */
let focusPanelOnOpen = false;

export function CustomerRowLink({
  href,
  panelHref,
  selected,
  className,
  children,
}: {
  href: string;
  panelHref: string;
  selected: boolean;
  className?: string;
  children: ReactNode;
}) {
  const router = useRouter();
  const open = (event: MouseEvent<HTMLAnchorElement>) => {
    if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    if (!window.matchMedia(CUSTOMER_PANEL_MEDIA).matches) return;
    event.preventDefault();
    focusPanelOnOpen = true;
    router.push(panelHref, { scroll: false });
  };
  return (
    <Link href={href} className={className} onClick={open} aria-current={selected ? "true" : undefined}>
      {children}
    </Link>
  );
}

/** The panel's heading takes focus when a row opens a customer in it, so a keyboard or screen reader follows. */
export function PanelHeading({ id, customerId, children }: { id: string; customerId: string; children: ReactNode }) {
  const ref = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    if (!focusPanelOnOpen) return;
    focusPanelOnOpen = false;
    ref.current?.focus();
  }, [customerId]);
  return (
    <h2 id={id} ref={ref} tabIndex={-1}>
      {children}
    </h2>
  );
}
