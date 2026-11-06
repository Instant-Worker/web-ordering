import "server-only";
import { sql, type Kysely } from "kysely";
import { QUEUE_PREPARING_STATUSES, QUEUE_TAKEN_VISIBLE_MS, QUEUE_WINDOW_MS, queueEntries, type QueueEntry } from "@/lib/ordering/queue";
import type { DB } from "@/server/db/types";

const ROWS_MAX = 120;

/**
 * The queue of one store: orders the kitchen has and has not finished, plus those completed in the last 2 minutes.
 * Only orders placed in the last 12 hours (to the millisecond, the limit included) are listed; a code shared by two of them
 * shows the hour placed. "The kitchen has it" is the rule of the Counter's kitchen list: not waiting for a payment at the counter, not a
 * scheduled order before its release, never a test order. The number comes from `orders.buzzer_number`, the column the
 * status page and Studio read (ADR-098). Reads one merchant's one store, and returns no id, name or amount.
 */
export async function loadQueue(db: Kysely<DB>, merchantId: string, storeId: string, timeZone: string, now: Date = new Date(), limit: number = ROWS_MAX): Promise<QueueEntry[]> {
  const since = new Date(now.getTime() - QUEUE_TAKEN_VISIBLE_MS);
  const placedSince = new Date(now.getTime() - QUEUE_WINDOW_MS);
  const rows = await db
    .selectFrom("orders")
    .select(["order_no", "buzzer_number", "status", "placed_at"])
    .where("merchant_id", "=", merchantId)
    .where("store_id", "=", storeId)
    // A scheduled order counts from its release, not from the day it was booked.
    .where(sql<boolean>`COALESCE(kitchen_released_at, placed_at) >= ${placedSince}`)
    .where("is_test", "=", false)
    .where("kitchen_awaits_payment", "=", false)
    .where(sql<boolean>`(kitchen_release_at IS NULL OR kitchen_released_at IS NOT NULL)`)
    .where((eb) =>
      eb.or([eb("status", "in", [...QUEUE_PREPARING_STATUSES, "ready"]), eb.and([eb("status", "=", "completed"), eb("completed_at", ">", since)])]),
    )
    // Newest first, so a store with more open orders than fits drops the oldest, never the number that just turned ready; shown oldest first.
    .orderBy("placed_at", "desc")
    .orderBy("id", "desc")
    .limit(limit)
    .execute();
  return queueEntries(rows.reverse().map((row) => ({ buzzerNumber: row.buzzer_number, orderNo: row.order_no, status: row.status, placedAt: row.placed_at })), timeZone);
}

/** The store a screen shows, by its code, within an active merchant. */
export async function findQueueStore(db: Kysely<DB>, tenantSlug: string, storeCode: string) {
  return (
    (await db
      .selectFrom("stores as st")
      .innerJoin("merchants as m", "m.id", "st.merchant_id")
      .select(["m.id as merchant_id", "st.id as store_id", "st.name as store_name", "st.timezone"])
      .where("m.slug", "=", tenantSlug)
      .where("m.status", "=", "active")
      .where("m.deleted_at", "is", null)
      .where("st.code", "=", storeCode)
      .where("st.is_active", "=", true)
      .executeTakeFirst()) ?? null
  );
}
