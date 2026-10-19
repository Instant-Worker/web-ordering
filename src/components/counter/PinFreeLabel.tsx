"use client";

import { useEffect, useState } from "react";

/*
 * "Bisa dibatalkan tanpa PIN · 1:20" on a line of the order sheet (#363). The server says until when
 * the line can still be taken off without a PIN (`pinFree.until`, the rule the void and the cancel
 * apply) and what its own time was when it answered (`serverNow`). The countdown runs from the
 * difference between the two, counted on this device from when the answer arrived (`receivedAt`, not
 * when the label mounted), so a tablet clock that is minutes off does not change it, and a sheet that
 * opens again on an answer it already had does not get its seconds back. Once it reaches 0 the label
 * goes; a new read of the order starts it again from the server's numbers.
 *
 * `role="timer"` is not a live region by default, so a screen reader reads the time when the cashier
 * reaches the line and is not interrupted every second.
 */

/** "1:20" for 80 seconds left; a part second counts as a whole one, so 0:00 is never shown. */
export function formatCountdown(ms: number): string {
  const seconds = Math.max(Math.ceil(ms / 1000), 0);
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
}

/** Time left on this device's clock, `now`, for an answer that arrived at `receivedAt`. */
export function pinFreeLeft(until: string, serverNow: string, receivedAt: number, now: number): number {
  return Date.parse(until) - Date.parse(serverNow) - (now - receivedAt);
}

/**
 * `scope`: "order" when every open line of the order is still PIN-free, so the whole order can be
 * cancelled without a PIN too; "item" when only this line is, and the label says so, since a cancel
 * is decided over every open line (review 5569461243 of #380).
 */
export function PinFreeLabel({
  pinFree,
  serverNow,
  receivedAt,
  scope = "order",
}: {
  pinFree: { until: string | null } | null | undefined;
  serverNow: string | undefined;
  /** This device's clock when the answer arrived (`useResource`); the countdown runs from then. */
  receivedAt: number | null;
  scope?: "order" | "item";
}) {
  const until = pinFree?.until ?? null;
  // The first render reads the clock once, so a sheet opened on an older answer starts right; the
  // interval keeps it current after that.
  const [now, setNow] = useState<number>(() => Date.now());

  useEffect(() => {
    // An older server sends no `serverNow`, and an answer with no receipt time cannot be timed.
    if (!until || !serverNow || receivedAt === null) return;
    const tick = () => {
      const t = Date.now();
      setNow(t);
      if (pinFreeLeft(until, serverNow, receivedAt, t) <= 0) clearInterval(id);
    };
    const id = setInterval(tick, 1000);
    return () => clearInterval(id);
  }, [until, serverNow, receivedAt]);

  if (!pinFree) return null;
  const text = scope === "order" ? "Bisa dibatalkan tanpa PIN" : "Item ini bisa dibatalkan tanpa PIN";
  // A scheduled order still held for its release: no PIN until the kitchen gets it, and no clock yet.
  if (!until) return <span className="c-pin-free">{text}</span>;
  const left = serverNow && receivedAt !== null ? pinFreeLeft(until, serverNow, receivedAt, Math.max(now, receivedAt)) : null;
  if (left === null || left <= 0) return null;
  return (
    <span className="c-pin-free" role="timer">
      {text} · {formatCountdown(left)}
    </span>
  );
}
