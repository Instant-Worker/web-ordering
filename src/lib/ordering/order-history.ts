/*
 * The orders this phone has placed, kept in this browser (#1438), so a guest can open an old order's
 * status again without logging in. Only what is needed to find the order is stored: its id, the brand's
 * slug and name, its number and when it was placed. No name, phone number or items. The status page
 * reads the order from the server by its id, so nothing here is trusted for what the order holds.
 *
 * The list is shown per brand today; each entry carries its brand so a list across brands needs no
 * change to what is stored.
 */

const KEY = "servana-order-history";
const VERSION = 1;
export const HISTORY_MAX_ENTRIES = 30;
export const HISTORY_MAX_AGE_MS = 30 * 24 * 60 * 60 * 1000;

export interface HistoryEntry {
  id: string;
  slug: string;
  brand: string;
  orderNo: string;
  /** When the order was placed, ms since the epoch. */
  at: number;
}

type Store = Pick<Storage, "getItem" | "setItem" | "removeItem">;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function valid(value: unknown): value is HistoryEntry {
  if (!value || typeof value !== "object") return false;
  const entry = value as Record<string, unknown>;
  return (
    typeof entry.id === "string" && UUID.test(entry.id) &&
    typeof entry.slug === "string" && entry.slug.length > 0 && entry.slug.length <= 80 &&
    typeof entry.brand === "string" && entry.brand.length <= 120 &&
    typeof entry.orderNo === "string" && entry.orderNo.length > 0 && entry.orderNo.length <= 40 &&
    typeof entry.at === "number" && Number.isFinite(entry.at)
  );
}

/** Newest first; entries past the age or count limit are dropped. */
export function pruneHistory(entries: readonly HistoryEntry[], now: number): HistoryEntry[] {
  return entries
    .filter((entry) => now - entry.at <= HISTORY_MAX_AGE_MS && entry.at <= now + 60_000)
    .sort((a, b) => b.at - a.at)
    .slice(0, HISTORY_MAX_ENTRIES);
}

/** The stored list; anything that is not what this code wrote reads as empty. */
export function readHistory(store: Store | null, now: number): HistoryEntry[] {
  if (!store) return [];
  try {
    const parsed = JSON.parse(store.getItem(KEY) ?? "null") as { v?: number; orders?: unknown } | null;
    if (!parsed || parsed.v !== VERSION || !Array.isArray(parsed.orders)) return [];
    const kept = pruneHistory(parsed.orders.filter(valid), now);
    // Entries past the limits leave storage on the next read, not only on the next order.
    if (kept.length !== parsed.orders.length) write(store, kept);
    return kept;
  } catch {
    return [];
  }
}

function write(store: Store, entries: readonly HistoryEntry[]) {
  try {
    if (entries.length) store.setItem(KEY, JSON.stringify({ v: VERSION, orders: entries }));
    else store.removeItem(KEY);
  } catch {
    // Storage full or blocked: the order is still placed, only the list is lost.
  }
}

/** Adds an order, or refreshes its brand and number if it is already listed. Returns the new list. */
export function rememberOrder(store: Store | null, entry: HistoryEntry, now: number): HistoryEntry[] {
  if (!store || !valid(entry)) return readHistory(store, now);
  const id = entry.id.toLowerCase();
  const current = readHistory(store, now);
  const others = current.filter((item) => item.id !== id);
  const existing = current.find((item) => item.id === id);
  const next = pruneHistory([...others, { ...entry, id, at: existing?.at ?? entry.at }], now);
  write(store, next);
  return next;
}

/** Deletes this brand's orders; the other brands' stay. */
export function clearHistory(store: Store | null, slug: string, now: number): HistoryEntry[] {
  if (!store) return [];
  const rest = readHistory(store, now).filter((entry) => entry.slug !== slug);
  write(store, rest);
  return rest;
}

export const browserStore = (): Store | null => {
  try {
    return typeof window === "undefined" ? null : window.localStorage;
  } catch {
    return null;
  }
};

/** Orders of one brand, newest first. */
export const historyOf = (entries: readonly HistoryEntry[], slug: string) => entries.filter((entry) => entry.slug === slug);
