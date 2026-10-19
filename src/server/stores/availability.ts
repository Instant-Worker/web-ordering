import "server-only";
import type { Kysely } from "kysely";
import type { DB } from "@/server/db/types";
import { isPausedNow } from "./config";
import { localClock, openState, type OpenState } from "./hours";

export interface OrderingState extends Omit<OpenState, "reason"> {
  /** "view_only" is the e-menu: guests see the menu and cannot order, whatever the time. */
  mode: "order" | "view_only";
  /** "no_payment" is set by the guest page, never here: no gateway and no way to take money at the till (#201). */
  reason?: OpenState["reason"] | "no_payment";
  /** The merchant's note for guests, only while the store is paused or closed for the day. */
  message?: string;
}

/**
 * Whether guests can order at a store right now: its e-menu mode, pause, closure dates, opening hours
 * and "last order before close", read the same way Studio shows them.
 */
export async function storeOrderingState(db: Kysely<DB>, storeId: string, now: Date = new Date()): Promise<OrderingState> {
  const [store, settings, hours] = await Promise.all([
    db.selectFrom("stores").select("timezone").where("id", "=", storeId).executeTakeFirstOrThrow(),
    db
      .selectFrom("effective_store_settings")
      .select(["web_ordering_mode", "last_order_before_close_min", "is_paused", "paused_until"])
      .where("store_id", "=", storeId)
      .executeTakeFirst(),
    db
      .selectFrom("store_hours")
      .select(["day_of_week", "open_time", "close_time"])
      .where("store_id", "=", storeId)
      .where("channel", "is", null)
      .execute(),
  ]);
  const mode = settings?.web_ordering_mode === "view_only" ? "view_only" : "order";
  if (settings && isPausedNow(settings.is_paused ?? false, settings.paused_until ?? null, now)) {
    // The view has no pause note, so it is read from the store's own row only when the store is paused.
    const own = await db.selectFrom("store_settings").select("pause_message").where("store_id", "=", storeId).executeTakeFirst();
    return { mode, open: false, reason: "paused", ...(own?.pause_message ? { message: own.pause_message } : {}) };
  }
  const today = localClock(now, store.timezone).date;
  const closures = await db
    .selectFrom("store_closures")
    .select(["closed_on", "guest_message"])
    .where("store_id", "=", storeId)
    .where("closed_on", "=", today as unknown as Date)
    .execute();
  const state = openState(
    hours.map((h) => ({ day: h.day_of_week, open: h.open_time.slice(0, 5), close: h.close_time.slice(0, 5) })),
    new Set(closures.length ? [today] : []),
    store.timezone,
    now,
    Number(settings?.last_order_before_close_min ?? 0),
  );
  const message = state.reason === "closed_day" ? closures[0]?.guest_message : null;
  return { mode, ...state, ...(message ? { message } : {}) };
}

/**
 * Whether today, in the store's time zone as guests see it, is one of its closure dates. A closure stops
 * guest orders only; Counter keeps selling and shows a banner from this (#368).
 */
export async function isClosedToday(db: Kysely<DB>, storeId: string, timeZone: string, now: Date = new Date()): Promise<boolean> {
  const today = localClock(now, timeZone).date;
  const row = await db
    .selectFrom("store_closures")
    .select("closed_on")
    .where("store_id", "=", storeId)
    .where("closed_on", "=", today as unknown as Date)
    .executeTakeFirst();
  return row !== undefined;
}
