import { sql, type Kysely } from "kysely";
import type { DB } from "@/server/db/types";
import { realOrder } from "@/server/order/test-orders";

/*
 * Online payments across merchants, read only (ADM-03). Online means a gateway took it (`integration_id` set); cash and
 * Counter payments are not here. Actions on money stay with the merchant or the logged refund flow.
 */

export const PAYMENT_STATUSES = ["pending", "paid", "expired", "failed", "cancelled"] as const;
export type PaymentStatus = (typeof PAYMENT_STATUSES)[number];
export const PAYMENT_LIST_LIMIT = 100;

export const parsePaymentStatus = (value: string | undefined): PaymentStatus | null => (PAYMENT_STATUSES as readonly string[]).includes(value ?? "") ? (value as PaymentStatus) : null;

export async function listOnlinePayments(db: Kysely<DB>, filter: { status?: PaymentStatus | null; merchantId?: string }) {
  let query = db
    .selectFrom("payments as p")
    .innerJoin("orders as o", "o.id", "p.order_id")
    .innerJoin("merchants as m", "m.id", "o.merchant_id")
    .innerJoin("stores as s", "s.id", "o.store_id")
    .innerJoin("merchant_payment_methods as mpm", "mpm.id", "p.merchant_payment_method_id")
    .select(["p.id", "p.amount", "p.status", "p.created_at", "p.paid_at", "p.provider_status", "m.name as merchant_name", "m.slug as merchant_slug", "s.name as store_name", "mpm.payment_method_code as method", "o.order_no"])
    .where("p.integration_id", "is not", null)
    .where(realOrder("o"))
    .orderBy("p.created_at", "desc")
    .limit(PAYMENT_LIST_LIMIT);
  if (filter.status) query = query.where("p.status", "=", filter.status);
  if (filter.merchantId) query = query.where("o.merchant_id", "=", filter.merchantId);
  const rows = await query.execute();
  return rows.map((row) => ({ ...row, amount: Number(row.amount) }));
}

/** Payments waiting for the guest or the gateway right now, across merchants or for one. */
export async function countActivePayments(db: Kysely<DB>, merchantId?: string): Promise<number> {
  let query = db
    .selectFrom("payments as p")
    .innerJoin("orders as o", "o.id", "p.order_id")
    .select(sql<string>`count(*)`.as("n"))
    .where("p.integration_id", "is not", null)
    .where("p.status", "=", "pending")
    .where(sql<boolean>`p.expires_at IS NULL OR p.expires_at > now()`)
    .where(realOrder("o"));
  if (merchantId) query = query.where("o.merchant_id", "=", merchantId);
  return Number((await query.executeTakeFirstOrThrow()).n);
}
