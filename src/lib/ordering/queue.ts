import { BUZZER_HARD_MAX, checkBuzzer } from "./buzzer";

/**
 * The queue screen (ORD2-13b, ADR-099): what a cafe's wall display shows. Pure rules shared by the server that picks
 * the orders and the screen that draws them. Nothing here is customer data: a number or a code, never a name.
 */

/** Orders the kitchen has: they wait in the first column. `pending_payment` is not here (R-BZ-14); the server also leaves out an order whose payment the kitchen still awaits. */
export const QUEUE_PREPARING_STATUSES = ["placed", "sent_to_pos", "pos_failed", "preparing"] as const;
/** An order stays on the screen this long after it is completed (R-BZ-12). */
export const QUEUE_TAKEN_VISIBLE_MS = 2 * 60 * 1000;
/** The screen lists only orders placed within this window (PM, 2026-11-06); an older open order is for Studio's "Buzzer N > 12 jam" badge, not the wall. */
export const QUEUE_WINDOW_MS = 12 * 60 * 60 * 1000;
/** The screen asks again this often; "Menyambung ulang" shows once the answer is this much late. */
export const QUEUE_POLL_MS = 5000;
export const QUEUE_STALE_MS = 3 * QUEUE_POLL_MS;

export type QueueColumn = "preparing" | "ready";
export interface QueueEntry {
  /** What the pager says: its number, or the order's code when it has none. The code and the number never show together (PM, part D). */
  label: string;
  kind: "buzzer" | "code";
  column: QueueColumn;
  /** Completed less than 2 minutes ago: shown dimmed until it leaves. */
  taken: boolean;
  /** "13:05" in the store's time zone: set only on a code that two listed orders share, so the two cards tell apart. */
  time?: string;
}

/** The number counts only when `checkBuzzer` would accept it, so a stray value never shows as a pager number. */
export function queueEntry(order: { buzzerNumber: number | null; orderNo: string; status: string }): QueueEntry {
  const checked = checkBuzzer(order.buzzerNumber, "optional", BUZZER_HARD_MAX);
  const column: QueueColumn = order.status === "ready" || order.status === "completed" ? "ready" : "preparing";
  const taken = order.status === "completed";
  return checked.ok && checked.value !== null
    ? { label: String(checked.value), kind: "buzzer", column, taken }
    : { label: order.orderNo, kind: "code", column, taken };
}

/** A key that is the same for the same entry on the next poll; the screen never gets an order id, which is the guest's key to the order (ADR-041). */
export const queueKey = (entry: QueueEntry) => `${entry.kind}:${entry.label}`;
/** The key of a card in the list: two cards of one code differ by their hour. Not the entry's identity (`queueKey`), which must not change when its twin leaves. */
export const queueCardKey = (entry: QueueEntry) => `${queueKey(entry)}${entry.time ? `@${entry.time}` : ""}`;

/** Entries of the listed orders, oldest first. A code that more than one listed order carries (the daily sequence repeats) gets the hour it was placed. */
export function queueEntries(orders: readonly { buzzerNumber: number | null; orderNo: string; status: string; placedAt: Date }[], timeZone: string): QueueEntry[] {
  const entries = orders.map((o) => queueEntry(o));
  const seen = new Map<string, number>();
  for (const e of entries) if (e.kind === "code") seen.set(e.label, (seen.get(e.label) ?? 0) + 1);
  const clock = new Intl.DateTimeFormat("en-GB", { hour: "2-digit", minute: "2-digit", hourCycle: "h23", timeZone });
  return entries.map((e, i) => (e.kind === "code" && seen.get(e.label)! > 1 ? { ...e, time: clock.format(orders[i].placedAt) } : e));
}

/** Keys of the ready column that were not in it before: the numbers to flash and to announce. */
export function newlyReady(before: readonly QueueEntry[], after: readonly QueueEntry[]): QueueEntry[] {
  const known = new Set(before.filter((e) => e.column === "ready").map(queueKey));
  return after.filter((e) => e.column === "ready" && !e.taken && !known.has(queueKey(e)));
}

/** A column with more numbers than fit shows them in pages; the page turns this often (#919). */
export const QUEUE_PAGE_MS = 8000;

/**
 * Which slice of a column is on the screen. `capacity` is how many cards fit (0 = not measured: show all), `turn` counts
 * the page turns so far. Every number gets its page, none is cut off, and a shrinking list never leaves an empty page.
 */
export function queuePage(total: number, capacity: number, turn: number): { from: number; to: number; page: number; pages: number } {
  if (capacity < 1 || total <= capacity) return { from: 0, to: total, page: 0, pages: 1 };
  const pages = Math.ceil(total / capacity);
  const page = ((turn % pages) + pages) % pages;
  return { from: page * capacity, to: Math.min(total, (page + 1) * capacity), page, pages };
}
