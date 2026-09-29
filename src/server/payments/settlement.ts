import "server-only";
import { sql, type Kysely } from "kysely";
import type { DB } from "@/server/db/types";
import { captureServerMessage } from "@/server/telemetry/posthog";

/*
 * Pieces of the online payment lifecycle (ADR-034) that Servana Counter uses too, kept apart from
 * online.ts so Counter code does not import the gateway plumbing.
 */

/** A pending payment past its time is expired locally this long after, if the gateway still has not ended it. */
export const EXPIRY_GRACE_MS = 2 * 60_000;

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
     WHERE oi.order_id = ${orderId} AND d.track_stock AND oi.voided_at IS NULL`.execute(trx);
}

/**
 * Counter is taking over an order whose guest did not finish paying online (ADR-034): the gateway
 * payment is past its time and its grace, so it ends here as `expired`, with `servana:<reason>` as its
 * status, in the Counter command's own transaction. Unlike the sweep, the order is left as it is, so
 * the cashier can take the money, void or cancel it. A late settlement from the gateway still goes
 * through applyProviderStatus: it revives the order if nothing else paid it, or is recorded as
 * `duplicate_payment` (reported, to refund) if the counter did.
 */
export async function endPaymentForCounter(trx: Kysely<DB>, paymentId: string, reason: string, now: Date): Promise<boolean> {
  const ended = await trx
    .updateTable("payments")
    .set({ status: "expired", provider_status: `servana:${reason}`, status_checked_at: now })
    .where("id", "=", paymentId)
    .where("status", "=", "pending")
    .executeTakeFirst();
  if (Number(ended.numUpdatedRows) === 0) return false;
  await closeMismatchEvents(trx, paymentId, now);
  captureServerMessage("online payment ended by the counter after its time", { service: "order", tags: { area: "payments", payment_id: paymentId, reason } });
  return true;
}
