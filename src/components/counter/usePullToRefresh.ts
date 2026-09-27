"use client";

import { useEffect, useRef, useState, type RefObject } from "react";

/** How far (px) the finger must pull down, past the resistance, before letting go reloads. */
export const PULL_THRESHOLD = 72;
const MAX_PULL = 120;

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
    let distance = 0;
    let busy = false;

    const onStart = (e: TouchEvent) => {
      if (busy || el.scrollTop > 0 || e.touches.length !== 1) return;
      // A drag inside a sheet or a horizontal list is not a pull on the page.
      if ((e.target as Element | null)?.closest("[role=dialog], .c-chips")) return;
      startY = e.touches[0].clientY;
      distance = 0;
    };
    const onMove = (e: TouchEvent) => {
      if (startY === null) return;
      const dy = e.touches[0].clientY - startY;
      if (dy <= 0 || el.scrollTop > 0) {
        distance = 0;
        setPull(0);
        return;
      }
      // Resistance: the indicator moves less than the finger.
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
