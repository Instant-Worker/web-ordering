import "server-only";
import type { Kysely } from "kysely";
import type { DB } from "@/server/db/types";
import { isPausedNow } from "@/lib/stores/pause";
import { accessibleStoreIds } from "./access";
import { toDateString } from "./config";
import { localClock } from "./hours";

interface ClosureStore {
  storeId: string;
  storeName: string;
  storeCode: string;
  timezone: string;
  /** The note guests see. */
  message: string | null;
}

/** A store that is not taking guest orders now; `until` null means until someone reopens it. */
export interface PausedEntry extends ClosureStore {
  kind: "paused";
  until: Date | null;
}

/** A closure date today or later, in the store's own time zone. */
export interface ClosedEntry extends ClosureStore {
  kind: "closed";
  date: string;
  isToday: boolean;
  /** A note for staff; guests never see it. */
  reason: string | null;
}

export type ClosureEntry = PausedEntry | ClosedEntry;

/**
 * Every pause in force and every closure date from today on, across the merchant's stores the
 * membership manages: pauses first (soonest to reopen first, open-ended last), then closures by date.
 */
export async function listClosures(
  db: Kysely<DB>,
  merchantId: string,
  membershipId: string | null,
  now: Date = new Date(),
): Promise<ClosureEntry[]> {
  const allowed = await accessibleStoreIds(db, merchantId, membershipId);
  const stores = (
    await db
      .selectFrom("stores as s")
      .leftJoin("store_settings as ss", "ss.store_id", "s.id")
      .select(["s.id", "s.name", "s.code", "s.timezone", "ss.is_paused", "ss.paused_until", "ss.pause_message"])
      .where("s.merchant_id", "=", merchantId)
      .where("s.deleted_at", "is", null)
      .execute()
  ).filter((store) => !allowed || allowed.has(store.id));
  if (stores.length === 0) return [];

  const base = (store: (typeof stores)[number]) => ({ storeId: store.id, storeName: store.name, storeCode: store.code, timezone: store.timezone });
  const paused: PausedEntry[] = stores
    .filter((store) => isPausedNow(Boolean(store.is_paused), store.paused_until ? new Date(store.paused_until) : null, now))
    .map((store): PausedEntry => ({ ...base(store), kind: "paused", until: store.paused_until ? new Date(store.paused_until) : null, message: store.pause_message }))
    .sort((a, b) => (a.until?.getTime() ?? Infinity) - (b.until?.getTime() ?? Infinity) || a.storeName.localeCompare(b.storeName));

  // Each store's "today" is local to it: read from the earliest of them, then drop each store's past dates.
  const todayOf = new Map(stores.map((store) => [store.id, localClock(now, store.timezone).date]));
  const earliest = [...todayOf.values()].sort()[0];
  const rows = await db
    .selectFrom("store_closures as c")
    .innerJoin("stores as s", "s.id", "c.store_id")
    .select(["c.store_id", "c.closed_on", "c.reason", "c.guest_message"])
    .where("s.merchant_id", "=", merchantId)
    .where("c.store_id", "in", stores.map((store) => store.id))
    .where("c.closed_on", ">=", earliest as unknown as Date)
    .orderBy("c.closed_on")
    .execute();
  const byId = new Map(stores.map((store) => [store.id, store]));
  const closed: ClosedEntry[] = [];
  for (const row of rows) {
    const date = toDateString(row.closed_on);
    const today = todayOf.get(row.store_id)!;
    if (date < today) continue;
    closed.push({ ...base(byId.get(row.store_id)!), kind: "closed", date, isToday: date === today, reason: row.reason, message: row.guest_message });
  }
  closed.sort((a, b) => a.date.localeCompare(b.date) || a.storeName.localeCompare(b.storeName));
  return [...paused, ...closed];
}
