import "server-only";
import type { Kysely } from "kysely";
import type { CrmTx } from "@/server/crm/db";
import { settlePointHolds } from "@/server/crm/points";
import { commitOrderVouchers, holdOrderVouchersUntil, settleVoucherHolds } from "@/server/crm/vouchers";
import type { DB } from "@/server/db/types";
import { scoreClosedShiftSafely, shiftForDoubleUse } from "@/server/anomaly/shifts";
import { captureServerMessage } from "@/server/telemetry/posthog";

/*
 * Points and vouchers held at checkout for an order paid online first follow its payment (ADR-035).
 * These run inside the transaction that changes the payment, after the order's lock, the order row and
 * the payment row (ADR-034's lock order), so the loyalty change commits or rolls back with the payment.
 * The CRM relay still applies the same rules later from the order's state; both only move a hold that
 * is still in the state they expect, so either may run first, and running one twice changes nothing.
 */

/** `trx` is a transaction on the application database; CRM code only sees its own tables (ADR-018). */
const crm = (trx: Kysely<DB>) => trx as unknown as CrmTx;

/** What a voucher discount given twice is called on the order (#145, PM decision 18 Oct 2026). */
export const DOUBLE_USED_NOTE = "Voucher terpakai ganda";

/**
 * The order is paid: its point holds are posted and its vouchers committed, including a voucher its
 * discount was priced with whose hold was released before the payment settled.
 *
 * When that voucher went to another order meanwhile, the order stays paid at what the guest paid and
 * nobody is charged again. Its discount is marked `double_used_at` with a line in the order's history,
 * "Voucher terpakai ganda", and counts in the cashier shift anomaly score (ADR-062, ADR-053).
 */
export async function commitOrderLoyalty(trx: Kysely<DB>, merchantId: string, orderId: string, now: Date): Promise<void> {
  const discounts = await trx
    .selectFrom("order_discounts")
    .select("crm_voucher_redemption_id")
    .where("order_id", "=", orderId)
    .where("crm_voucher_redemption_id", "is not", null)
    .execute();
  const pricedWith = discounts.map((d) => d.crm_voucher_redemption_id!);
  await settlePointHolds(crm(trx), merchantId, orderId, "commit", now);
  const { conflicts, doubleUsed } = await commitOrderVouchers(crm(trx), merchantId, orderId, pricedWith, now);
  if (doubleUsed.length) {
    const marked = await trx
      .updateTable("order_discounts")
      .set({ double_used_at: now })
      .where("order_id", "=", orderId)
      .where("crm_voucher_redemption_id", "in", doubleUsed)
      .where("double_used_at", "is", null)
      .returning(["name", "amount"])
      .execute();
    if (marked.length) {
      const order = await trx.selectFrom("orders").select("status").where("id", "=", orderId).executeTakeFirstOrThrow();
      const idr = (value: string | number) => `Rp${Number(value).toLocaleString("id-ID")}`;
      await trx
        .insertInto("order_status_history")
        .values({
          order_id: orderId,
          from_status: order.status,
          to_status: order.status,
          actor_type: "system",
          note: `${DOUBLE_USED_NOTE}: ${marked.map((d) => `${JSON.stringify(d.name)} ${idr(d.amount)}`).join(", ")}; vouchernya sudah dipakai pesanan lain sebelum pembayaran ini lunas.`,
          created_at: now,
        })
        .execute();
      // The shift it counts for was usually closed and scored before this late payment, so it is
      // scored again here; under a savepoint, so a scoring error never fails the settlement.
      const shiftId = await shiftForDoubleUse(trx, merchantId, orderId, now);
      if (shiftId) await scoreClosedShiftSafely(trx, merchantId, shiftId, now);
    }
  }
  if (conflicts) {
    // The guest paid the discounted total, but the voucher went to another order after this one's
    // hold was released. Staff decide; the payment is not held up for it.
    captureServerMessage("paid order's voucher was redeemed again before its payment settled", { service: "crm", tags: { order_id: orderId, conflicts } });
  }
}

/**
 * A payment for the order opened: its voucher holds last until `until`, that payment's time plus the
 * margin (`voucherHoldUntil`), so they follow the payment timeout and not a hold time of their own
 * (ADR-062). Point holds keep their own 15 minutes.
 */
export async function holdOrderVouchersForPayment(trx: Kysely<DB>, merchantId: string, orderId: string, until: Date): Promise<void> {
  await holdOrderVouchersUntil(crm(trx), merchantId, orderId, until);
}

/** One business day on top of the payment timeout. */
const BUSINESS_DAY_MINUTES = 24 * 60;

/**
 * The hold's expiry for a voucher on an order paid at the till, a Counter member voucher or a guest's
 * own on a pay-at-counter or table-bill order (Hermes and QA C1 on #607): the store's payment timeout
 * plus one business day. Counter's `settle` commits it when the money is taken; cancelling releases it;
 * a shift or day close with the order still open, or this expiry, gives it back (ADR-077).
 */
export async function tillHoldUntil(db: Kysely<DB>, storeId: string, now: Date): Promise<Date> {
  const row = await db.selectFrom("effective_store_settings").select("payment_timeout_min").where("store_id", "=", storeId).executeTakeFirst();
  const minutes = (row?.payment_timeout_min ?? 15) + BUSINESS_DAY_MINUTES;
  return new Date(now.getTime() + minutes * 60_000);
}

/** The order's payment ended without paying it: its point holds and voucher holds are given back. */
export async function releaseOrderLoyalty(trx: Kysely<DB>, merchantId: string, orderId: string, now: Date): Promise<void> {
  await settlePointHolds(crm(trx), merchantId, orderId, "release", now);
  await settleVoucherHolds(crm(trx), merchantId, orderId, "release", now);
}
