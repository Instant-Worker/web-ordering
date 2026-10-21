import { sql, type Kysely } from "kysely";
import { crmDb } from "@/server/crm/db";
import type { DB } from "@/server/db/types";
import type { CounterContext } from "./context";

/*
 * How long a member voucher held at the till lives (#403, Hermes review on #607). A hold that waits for
 * the counter payment must not outlive the order the merchant has given up on: the guest would lose the
 * voucher everywhere, and for a reward the points too. Three things give it back:
 * - its expiry, the store's payment timeout plus one business day, which the CRM tick's
 *   `releaseExpiredVoucherHolds` already applies to every other hold;
 * - closing the shift the order is on, and closing the business day, for orders still open then;
 * - the cashier removing it, or cancelling the order.
 * A payment that lands after the release commits the voucher again when it is still free, else the
 * discount is marked "Voucher terpakai ganda" (`commitOrderLoyalty`, ADR-062): the guest is never
 * charged again.
 */

/** One business day on top of the payment timeout. */
const BUSINESS_DAY_MINUTES = 24 * 60;

/** The hold's expiry for a member voucher used at the till now. */
export async function counterHoldUntil(db: Kysely<DB>, storeId: string, now: Date): Promise<Date> {
  const row = await db.selectFrom("effective_store_settings").select("payment_timeout_min").where("store_id", "=", storeId).executeTakeFirst();
  const minutes = (row?.payment_timeout_min ?? 15) + BUSINESS_DAY_MINUTES;
  return new Date(now.getTime() + minutes * 60_000);
}

const CLOSED = ["completed", "cancelled", "refunded", "expired"] as const;

/**
 * Gives back the member vouchers still held by orders of this store that are open at a shift close or
 * a day close. Returns how many orders had one, for the close summary. The discount stays on the
 * order, so what the guest was quoted does not move; a payment later settles as above.
 */
export async function releaseOpenOrderHolds(ctx: CounterContext, scope: { shiftId: string } | { businessDate: string }): Promise<number> {
  const orders = await ctx.db
    .selectFrom("orders as o")
    .innerJoin("order_discounts as d", "d.order_id", "o.id")
    .select("d.crm_voucher_redemption_id")
    .where("o.merchant_id", "=", ctx.device.merchantId)
    .where("o.store_id", "=", ctx.device.storeId)
    .$if("shiftId" in scope, (q) => q.where("o.shift_id", "=", (scope as { shiftId: string }).shiftId))
    .$if("businessDate" in scope, (q) => q.where("o.business_date", "=", sql<Date>`${(scope as { businessDate: string }).businessDate}::date`))
    .where("o.status", "not in", [...CLOSED])
    .where("o.is_test", "=", false)
    .where("d.applied_by", "is not", null)
    .where("d.crm_voucher_redemption_id", "is not", null)
    .execute();
  if (!orders.length) return 0;
  const released = await crmDb(ctx.db)
    .updateTable("crm_voucher_redemptions")
    .set({ status: "released", hold_expires_at: null })
    .where("merchant_id", "=", ctx.device.merchantId)
    .where("id", "in", orders.map((o) => o.crm_voucher_redemption_id!))
    .where("status", "=", "held")
    .returning("source_order_id")
    .execute();
  return new Set(released.map((r) => r.source_order_id)).size;
}

/** Proofs are for one order and 10 minutes; the CRM tick deletes them a day after they end (Hermes on #607). */
export async function purgeMemberProofs(db: Kysely<DB>, now: Date): Promise<number> {
  const result = await db
    .deleteFrom("counter_member_proofs")
    .where("expires_at", "<", new Date(now.getTime() - 24 * 3_600_000))
    .executeTakeFirst();
  return Number(result.numDeletedRows);
}
