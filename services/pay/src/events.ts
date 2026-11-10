import type { Transaction } from "kysely";
import type { DB } from "./db-types.ts";
import { uuidv7 } from "./ids.ts";

export type EventType =
  | "payment.created"
  | "payment.pending"
  | "payment.paid"
  | "payment.failed"
  | "payment.expired"
  | "payment.cancelled"
  | "payment.auto_cancelled"
  | "refund.created"
  | "refund.succeeded"
  | "refund.failed";

/**
 * Appends one event to the merchant's log inside the caller's transaction (outbox). The cursor row is
 * incremented in the same transaction, so a reader that has seen seq N has seen every event up to N:
 * the row lock makes two writers of one merchant take turns.
 */
export async function appendEvent(
  trx: Transaction<DB>,
  e: { merchantId: string; paymentId: string | null; type: EventType; paymentVersion: number | null; livemode: boolean; data: Record<string, unknown>; now: Date },
): Promise<number> {
  const cursor = await trx
    .insertInto("merchant_event_cursors")
    .values({ merchant_id: e.merchantId, last_seq: 1 })
    .onConflict((oc) => oc.column("merchant_id").doUpdateSet((eb) => ({ last_seq: eb("merchant_event_cursors.last_seq", "+", 1) })))
    .returning("last_seq")
    .executeTakeFirstOrThrow();
  await trx
    .insertInto("events")
    .values({
      merchant_id: e.merchantId,
      seq: cursor.last_seq,
      event_id: uuidv7(e.now),
      payment_id: e.paymentId,
      type: e.type,
      payment_version: e.paymentVersion,
      livemode: e.livemode,
      data: JSON.stringify(e.data),
      created_at: e.now,
    })
    .execute();
  return cursor.last_seq;
}
