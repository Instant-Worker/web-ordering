import type { Kysely } from "kysely";
import { sql } from "kysely";
import type { DB } from "@/server/db/types";

/*
 * The dishes behind Kak Servi's quick chips (ROB-11, #1108): what this branch really sold, counted from paid orders of the last
 * 30 days. Nothing is invented: a branch with too little data gets no chip. Only top-level lines count (an option's child dish is
 * not a dish a guest orders), and test orders, cancelled orders and voided lines do not.
 */
export const TOP_SELLER_DAYS = 30;
/** A dish needs this many paid orders before it is called a best seller, so two lucky orders never make a chip. */
export const TOP_SELLER_MIN_ORDERS = 3;
/** A few more than the chip row shows: a best seller that is sold out now is skipped and the next one takes its place. */
export const TOP_SELLER_LIMIT = 6;

export async function topSellerDishIds(db: Kysely<DB>, merchantId: string, storeId: string, now: Date = new Date()): Promise<string[]> {
  const since = new Date(now.getTime() - TOP_SELLER_DAYS * 86_400_000);
  const rows = await db
    .selectFrom("order_items as oi")
    .innerJoin("orders as o", "o.id", "oi.order_id")
    .select(["oi.dish_id"])
    .where("o.merchant_id", "=", merchantId)
    .where("o.store_id", "=", storeId)
    .where("o.payment_status", "=", "paid")
    .where("o.status", "not in", ["cancelled", "expired", "pending_payment"])
    .where("o.is_test", "=", false)
    .where("o.placed_at", ">=", since)
    .where("oi.parent_order_item_id", "is", null)
    .where("oi.voided_at", "is", null)
    .groupBy("oi.dish_id")
    .having(sql<number>`count(distinct o.id)`, ">=", TOP_SELLER_MIN_ORDERS)
    .orderBy(sql`sum(oi.qty)`, "desc")
    .orderBy("oi.dish_id")
    .limit(TOP_SELLER_LIMIT)
    .execute();
  return rows.map((row) => row.dish_id);
}
