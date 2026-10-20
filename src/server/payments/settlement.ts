import "server-only";
import { sql, type Kysely, type RawBuilder, type SqlBool } from "kysely";
import { releaseOrderLoyalty } from "@/server/crm-bridge/holds";
import type { DB } from "@/server/db/types";
import { captureServerMessage } from "@/server/telemetry/posthog";

/*
 * Pieces of the online payment lifecycle (ADR-034) that Servana Counter uses too, kept apart from
 * online.ts so Counter code does not import the gateway plumbing.
 */

/** A pending payment past its time is expired locally this long after, if the gateway still has not ended it. */
export const EXPIRY_GRACE_MS = 2 * 60_000;

/**
 * How long past its payment's grace a voucher hold lasts as a backstop (ADR-062). The payment ending
 * (the sweep, a notification, the counter) releases the hold first; this only frees a voucher whose
 * payment nothing ends, for example while the payments tick is paused.
 */
export const VOUCHER_HOLD_MARGIN_MS = 10 * 60_000;

/** When a voucher held for a payment expiring at `expiresAt` is released if nothing ended the payment. */
export const voucherHoldUntil = (expiresAt: Date) => new Date(expiresAt.getTime() + EXPIRY_GRACE_MS + VOUCHER_HOLD_MARGIN_MS);

/**
 * The one lock order for an order and its payments (ADR-034): the order's advisory lock `order:<id>`,
 * then the order row, then any payment row. Counter's lockOrder and takePayment take the same key
 * first (counter/auth.ts lockKey), so a gateway status and a Counter command on one order queue
 * behind each other instead of deadlocking. Returns the order row, or undefined when the order is
 * not this merchant's.
 */
export async function lockOrderForPayment(trx: Kysely<DB>, merchantId: string, orderId: string) {
  await sql`SELECT pg_advisory_xact_lock(hashtextextended(${`order:${orderId}`}, 0))`.execute(trx);
  return trx
    .selectFrom("orders")
    .select(["id", "store_id", "status", "payment_status", "grand_total", "cancel_reason"])
    .where("id", "=", orderId)
    .where("merchant_id", "=", merchantId)
    .forUpdate()
    .executeTakeFirst();
}

/**
 * What a payment row (`table` is its alias) still keeps for its order: its amount less every refund
 * not marked failed, pending or done. A gateway payment that settled too late for its order
 * (applyProviderStatus: `duplicate_payment`, `needs_refund`) is refunded in full and keeps nothing; one
 * that paid more than was outstanding keeps only the part that paid the order.
 */
export function keptAmount(table: "p" | "payments"): RawBuilder<string> {
  return sql<string>`(${sql.ref(`${table}.amount`)} - COALESCE((SELECT sum(r.amount) FROM refunds r WHERE r.payment_id = ${sql.ref(`${table}.id`)} AND r.status <> 'failed'), 0))`;
}

/** True for a payment row that still keeps money for its order (keptAmount above zero). */
export function notFullyRefunded(table: "p" | "payments"): RawBuilder<SqlBool> {
  return sql<SqlBool>`${keptAmount(table)} > 0`;
}

/**
 * Notifications left open because the gateway's answer did not match the payment (notify.ts answers
 * them 500 so the gateway resends). Once the payment is settled another way they are done.
 */
export async function closeMismatchEvents(trx: Kysely<DB>, paymentId: string, now: Date) {
  await trx
    .updateTable("webhook_events")
    .set({ processed_at: now })
    .where("processed_at", "is", null)
    .where("error", "=", "status_mismatch")
    .where("integration_id", "=", (eb) => eb.selectFrom("payments").select("integration_id").where("id", "=", paymentId))
    .where(sql<string>`payload->>'order_id'`, "=", paymentId)
    .execute();
}

/** Takes the order's stock once it is paid. Never refuses: the guest has paid, so a shortfall is the store's to resolve. */
export async function takeOrderStock(trx: Kysely<DB>, orderId: string) {
  await sql`
    INSERT INTO stock_movements (store_id, dish_id, type, qty, order_item_id)
    SELECT o.store_id, oi.dish_id, 'sale', -oi.qty, oi.id
      FROM order_items oi
      JOIN orders o ON o.id = oi.order_id
      JOIN dishes d ON d.id = oi.dish_id AND d.merchant_id = o.merchant_id
     WHERE oi.order_id = ${orderId} AND d.track_stock AND oi.voided_at IS NULL AND NOT o.is_test`.execute(trx);
}

/**
 * Counter is taking over an order whose guest did not finish paying online (ADR-034): the gateway
 * payment is past its time and its grace, so it ends here as `expired`, with `servana:<reason>` as its
 * status, in the Counter command's own transaction (which holds the order's lock). The order stays
 * `pending_payment` for the cashier to take the money, void or cancel it, and its `payment_status`
 * becomes `pay_at_counter`, so the guest's status page says to pay at the cashier instead of waiting
 * on a payment that can no longer be paid. A late settlement from the gateway still goes through
 * applyProviderStatus: it revives the order (still `pending_payment` here) if nothing else paid or
 * changed it, and otherwise is recorded for a refund. An order cancelled because its own payment
 * failed is never revived (ADR-074).
 */
export async function endPaymentForCounter(trx: Kysely<DB>, paymentId: string, reason: string, now: Date): Promise<boolean> {
  const ended = await trx
    .updateTable("payments")
    .set({ status: "expired", provider_status: `servana:${reason}`, status_checked_at: now })
    .where("id", "=", paymentId)
    .where("status", "=", "pending")
    .returning("order_id")
    .executeTakeFirst();
  if (!ended) return false;
  if (ended.order_id) {
    const order = await trx
      .updateTable("orders")
      .set({ payment_status: "pay_at_counter" })
      .where("id", "=", ended.order_id)
      .where("status", "=", "pending_payment")
      .where("payment_status", "=", "pending")
      .returning("merchant_id")
      .executeTakeFirst();
    // The online payment is over, so its holds are too (ADR-035). The order keeps its voucher discount
    // for the cashier; when the counter is paid, settle commits that voucher again (commitOrderLoyalty).
    if (order) await releaseOrderLoyalty(trx, order.merchant_id, ended.order_id, now);
  }
  await closeMismatchEvents(trx, paymentId, now);
  captureServerMessage("online payment ended by the counter after its time", { service: "order", tags: { area: "payments", payment_id: paymentId, reason } });
  return true;
}
