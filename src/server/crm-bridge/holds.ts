import "server-only";
import type { Kysely } from "kysely";
import type { CrmTx } from "@/server/crm/db";
import { settlePointHolds } from "@/server/crm/points";
import { commitOrderVouchers, settleVoucherHolds } from "@/server/crm/vouchers";
import type { DB } from "@/server/db/types";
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

/**
 * The order is paid: its point holds are posted and its vouchers committed, including a voucher its
 * discount was priced with whose hold was released before the payment settled.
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
  const { conflicts } = await commitOrderVouchers(crm(trx), merchantId, orderId, pricedWith, now);
  if (conflicts) {
    // The guest paid the discounted total, but the voucher went to another order after this one's
    // hold was released. Staff decide; the payment is not held up for it.
    captureServerMessage("paid order's voucher was redeemed again before its payment settled", { service: "crm", tags: { order_id: orderId, conflicts } });
  }
}

/** The order's payment ended without paying it: its point holds and voucher holds are given back. */
export async function releaseOrderLoyalty(trx: Kysely<DB>, merchantId: string, orderId: string, now: Date): Promise<void> {
  await settlePointHolds(crm(trx), merchantId, orderId, "release", now);
  await settleVoucherHolds(crm(trx), merchantId, orderId, "release", now);
}
