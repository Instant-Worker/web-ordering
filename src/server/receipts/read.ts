import type { Kysely } from "kysely";
import type { DB } from "@/server/db/types";
import { maskPhone } from "@/server/crm/contact";
import { getGuestOrder, type PlacedGuestOrder } from "@/server/order/place";

export interface CounterReceipt {
  order: PlacedGuestOrder;
  storeName: string;
  /** The branch's time zone, for the order's time. */
  timeZone: string;
  /** "+62 812-****-7890": the guest can tell it is theirs; nobody else learns the number. */
  phoneMasked: string;
}

const TOKEN = /^[A-Za-z0-9_-]{32,64}$/;

/**
 * The receipt behind a Counter receipt link (#402, R-ORD-7-02): only what the paper receipt shows. No
 * staff name, no member, no points balance. The token must belong to an order of this merchant, which
 * must be active; a test order never has one (the cashier's command refuses it).
 */
export async function getCounterReceipt(db: Kysely<DB>, merchantSlug: string, token: string): Promise<CounterReceipt | null> {
  if (!TOKEN.test(token)) return null;
  const row = await db
    .selectFrom("order_receipts as r")
    .innerJoin("merchants as m", "m.id", "r.merchant_id")
    .innerJoin("stores as s", (join) => join.onRef("s.id", "=", "r.store_id").onRef("s.merchant_id", "=", "r.merchant_id"))
    .select(["r.merchant_id", "r.order_id", "r.phone", "s.name as store_name", "s.timezone"])
    .where("r.token", "=", token)
    .where("m.slug", "=", merchantSlug)
    .where("m.status", "=", "active")
    .where("m.deleted_at", "is", null)
    .executeTakeFirst();
  if (!row) return null;
  const order = await getGuestOrder(db, row.merchant_id, row.order_id, ["web", "qr_table", "console"]);
  if (!order || order.isTest) return null;
  return { order, storeName: row.store_name, timeZone: row.timezone, phoneMasked: maskPhone(row.phone) };
}
