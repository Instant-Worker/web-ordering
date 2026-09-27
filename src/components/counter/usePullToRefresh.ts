"use client";

import { useEffect, useRef, useState, type RefObject } from "react";

/** How far (px) the finger must pull down, past the resistance, before letting go reloads. */
export const PULL_THRESHOLD = 72;
const MAX_PULL = 120;

/**
 * Whether the content under the finger is scrolled down anywhere between the touched element and
 * `root` (the screen): then a downward drag scrolls that list back up and must not be read as a pull.
 * The menu grid and the cart scroll inside the screen, not the screen itself.
 */
export function scrolledAbove(
  target: Element | null,
  root: Element,
  isScroller: (el: Element) => boolean = (el) => /(auto|scroll)/.test(getComputedStyle(el).overflowY),
): boolean {
  for (let el = target; el; el = el.parentElement) {
    if (el.scrollTop > 0 && (el === root || isScroller(el))) return true;
    if (el === root) return false;
  }
  return false;
}

/**
 * Pull to refresh on a scrolling element: a downward drag while it is scrolled to the top, released
 * past the threshold, runs `onRefresh`. Returns how far it is pulled (for the indicator) and whether
 * a refresh is running. `element` changes when the element is replaced (a new screen).
 */
export function usePullToRefresh(ref: RefObject<HTMLElement | null>, onRefresh: () => Promise<void>, element?: unknown) {
  const [pull, setPull] = useState(0);
  const [refreshing, setRefreshing] = useState(false);
  const refreshRef = useRef(onRefresh);
  useEffect(() => {
    refreshRef.current = onRefresh;
  });

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    let startY: number | null = null;
    let touched: Element | null = null;
    let distance = 0;
    let busy = false;

    const onStart = (e: TouchEvent) => {
      touched = e.target as Element | null;
      if (busy || e.touches.length !== 1 || scrolledAbove(touched, el)) return;
      // A drag inside a sheet or a horizontal list is not a pull on the page.
      if (touched?.closest("[role=dialog], .c-chips")) return;
      startY = e.touches[0].clientY;
      distance = 0;
    };
    const onMove = (e: TouchEvent) => {
      if (startY === null) return;
      const dy = e.touches[0].clientY - startY;
      if (dy <= 0 || scrolledAbove(touched, el)) {
        distance = 0;
        setPull(0);
        return;
      }
      // Resistance: the indicator moves less than the finger. Only a pull that got this far stops the
      // native scroll; a drag over a scrolled-down list returned above and scrolls it as usual.
      distance = Math.min(MAX_PULL, dy * 0.5);
      setPull(distance);
      if (e.cancelable && dy > 8) e.preventDefault();
    };
    const onEnd = () => {
      if (startY === null) return;
      startY = null;
      const reached = distance >= PULL_THRESHOLD * 0.75;
      distance = 0;
      setPull(0);
      if (!reached) return;
      busy = true;
      setRefreshing(true);
      void refreshRef.current().finally(() => {
        busy = false;
        setRefreshing(false);
      });
    };

    el.addEventListener("touchstart", onStart, { passive: true });
    el.addEventListener("touchmove", onMove, { passive: false });
    el.addEventListener("touchend", onEnd);
    el.addEventListener("touchcancel", onEnd);
    return () => {
      el.removeEventListener("touchstart", onStart);
      el.removeEventListener("touchmove", onMove);
      el.removeEventListener("touchend", onEnd);
      el.removeEventListener("touchcancel", onEnd);
    };
  }, [ref, element]);

  return { pull, refreshing };
}
