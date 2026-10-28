"use client";

import { useCallback, useEffect, useRef, type AnimationEvent, type ComponentPropsWithoutRef, type RefObject } from "react";

/*
 * What a CRM form says in the page after a save or a failure (in the flow of the page, not a fixed toast)
 * must be seen where the person is looking. On a phone it can sit under Studio's sticky header and the
 * sticky CRM tabs, or below the screen (#646, T1 of QA on #633 and #643). The scroll margin on
 * `.crm .crm-card`, `[role="status"]` and `[role="alert"]` in crm.css keeps it clear of the bars; this
 * brings it into view, nearest edge, without a smooth scroll, so reduced motion needs no special case.
 */

/**
 * Scrolls the element just far enough to show it, when `when` becomes something (a message, a count).
 * The first render does not scroll unless `onMount` says the element only exists once there is a message.
 */
export function useBringIntoView<T extends HTMLElement>(when: unknown, { onMount = false }: { onMount?: boolean } = {}): RefObject<T | null> {
  const ref = useRef<T | null>(null);
  const first = useRef(true);
  useEffect(() => {
    const skip = first.current && !onMount;
    first.current = false;
    if (!skip && when) ref.current?.scrollIntoView?.({ block: "nearest" });
    // The element is shown or changed when `when` does; `onMount` is fixed for the component.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [when]);
  return ref;
}

/**
 * A card that rises into place moves while it does: ask again when it has settled. Only its own
 * `crm-rise` counts; another animation inside it must not scroll the page.
 */
export function useBringIntoViewOnRise<T extends HTMLElement>(ref: RefObject<T | null>) {
  return useCallback(
    (event: AnimationEvent<T>) => {
      if (event.target === event.currentTarget && event.animationName === "crm-rise") ref.current?.scrollIntoView?.({ block: "nearest" });
    },
    [ref],
  );
}

/** A failure or confirmation shown only when there is one: brought into view as it appears. */
export function ResultMessage({ children, ...props }: ComponentPropsWithoutRef<"p">) {
  const ref = useBringIntoView<HTMLParagraphElement>(true, { onMount: true });
  return (
    <p ref={ref} {...props}>
      {children}
    </p>
  );
}
