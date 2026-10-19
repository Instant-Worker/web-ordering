"use client";

import { useEffect, useState } from "react";

/*
 * "Bisa dibatalkan tanpa PIN · 1:20" on a line of the order sheet (#363). The server says until when
 * the line can still be taken off without a PIN (`pinFree.until`, the rule the void and the cancel
 * apply) and what its own time was when it answered (`serverNow`). The countdown runs from the
 * difference between the two, counted on this device from when the answer arrived, so a tablet clock
 * that is minutes off does not change it. Once it reaches 0 the label goes; a new read of the order
 * starts it again from the server's numbers (render it with `key={serverNow}`).
 *
 * `role="timer"` is not a live region by default, so a screen reader reads the time when the cashier
 * reaches the line and is not interrupted every second.
 */

/** "1:20" for 80 seconds left; a part second counts as a whole one, so 0:00 is never shown. */
export function formatCountdown(ms: number): string {
  const seconds = Math.max(Math.ceil(ms / 1000), 0);
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
}

export function PinFreeLabel({ pinFree, serverNow }: { pinFree: { until: string | null } | null | undefined; serverNow: string | undefined }) {
  const until = pinFree?.until ?? null;
  // What was left when the server answered; an older server sends no `serverNow` and gets no countdown.
  const [left, setLeft] = useState<number | null>(() => (until && serverNow ? Date.parse(until) - Date.parse(serverNow) : null));

  useEffect(() => {
    if (!until || !serverNow) return;
    const base = Date.parse(until) - Date.parse(serverNow);
    const start = Date.now();
    const id = setInterval(() => {
      const next = base - (Date.now() - start);
      setLeft(next);
      if (next <= 0) clearInterval(id);
    }, 1000);
    return () => clearInterval(id);
  }, [until, serverNow]);

  if (!pinFree) return null;
  // A scheduled order still held for its release: no PIN until the kitchen gets it, and no clock yet.
  if (!until) return <span className="c-pin-free">Bisa dibatalkan tanpa PIN</span>;
  if (left === null || left <= 0) return null;
  return (
    <span className="c-pin-free" role="timer">
      Bisa dibatalkan tanpa PIN · {formatCountdown(left)}
    </span>
  );
}
