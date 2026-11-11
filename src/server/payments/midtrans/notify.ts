import "server-only";
import type { Kysely } from "kysely";
import { PaymentProviderError } from "@/lib/integrations/payment-provider";
import type { DB } from "@/server/db/types";
import { consumeRate } from "@/server/limits";
import { captureServerError, systemActor, trackServer } from "@/server/telemetry/posthog";
import { defaultProviderFactory, gatewayFrom, loadCredentials, type ProviderFactory } from "../gateway";
import { syncCounterQris } from "@/server/counter/qris";
import { paymentActor, syncPayment } from "../online";
import { parseMidtransGrossAmount } from "./money";
import { MidtransNotificationError, parseMidtransNotification, redactMidtransPayload } from "./notification";
import { verifyMidtransSignature } from "./signature";

/*
 * Midtrans HTTP notifications (ADR-034). A notification is authenticated with the merchant's server
 * key (an unsigned one is refused and never stored), stored once in `webhook_events` with its
 * signature removed, and then only prompts a server-to-server status check: the status API's answer,
 * not the notification body, changes the payment. Answers: 200 when handled or safely ignored, 400
 * for a malformed body, 401 for a bad signature, 429 when one payment's signed notifications come
 * faster than `payment_notification_order` allows, 500/503 when Midtrans should send it again (also a
 * paid transaction that does not match the payment, so it is never dropped as handled).
 */

export interface NotificationResult {
  status: 200 | 400 | 401 | 429 | 500 | 503;
  outcome: string;
}

/** webhook_events.error of a paid notification that did not match its payment. */
const MISMATCH = "status_mismatch";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const rejected = (reason: string, paymentId?: string) =>
  trackServer("order.payment_notification_rejected", { provider: "midtrans", reason, ...(paymentId ? { payment_id: paymentId } : {}) }, systemActor("payments"));

export async function handleMidtransNotification(
  db: Kysely<DB>,
  body: unknown,
  deps: { providerFactory?: ProviderFactory } = {},
  now: Date = new Date(),
): Promise<NotificationResult> {
  let notification;
  try {
    notification = parseMidtransNotification(body);
  } catch (error) {
    if (!(error instanceof MidtransNotificationError)) throw error;
    rejected("invalid");
    return { status: 400, outcome: "invalid" };
  }

  // Our Midtrans order ids are payment ids. Anything else (the dashboard's test button, another
  // system sharing the account) is acknowledged and left alone, so Midtrans stops resending it.
  const payment = UUID.test(notification.orderId)
    ? await db
        .selectFrom("payments as p")
        // The integration is the merchant's own; a guest's payment belongs to an order and a counter QRIS
        // (device_id set, #154) to an order or a table's bill, so the merchant comes from the integration.
        .innerJoin("integrations as i", "i.id", "p.integration_id")
        // The store comes from the order when there is one (a counter QRIS may belong to a table's bill).
        .leftJoin("orders as o", "o.id", "p.order_id")
        .select(["p.id", "p.amount", "p.integration_id", "p.device_id", "i.merchant_id", "o.store_id"])
        .where("p.provider_ref", "=", notification.orderId.toLowerCase())
        .where("i.provider_code", "=", "midtrans")
        .executeTakeFirst()
    : undefined;
  if (!payment?.integration_id) {
    rejected("unknown_payment");
    return { status: 200, outcome: "unknown_payment" };
  }
  const integrationId = payment.integration_id;

  const credentials = await loadCredentials(db, payment.merchant_id, integrationId);
  // Without the key the notification cannot be checked; Midtrans retries, and the status page and the sweep still check.
  if (credentials?.provider !== "midtrans") return { status: 503, outcome: "no_credentials" };
  // Only a signed notification is kept. An unsigned one is refused before anything is written, so
  // whoever can reach this address cannot fill webhook_events; a redacted line in the log is enough.
  if (!verifyMidtransSignature(notification, credentials.serverKey)) {
    console.warn(`midtrans notification with a bad signature for payment ${payment.id} (status ${notification.transactionStatus.slice(0, 40)}) was refused`);
    rejected("bad_signature", payment.id);
    return { status: 401, outcome: "bad_signature" };
  }
  // One row per distinct signed notification; Midtrans resending the same one is the same row.
  const externalId = [
    notification.transactionId ?? notification.orderId,
    notification.transactionStatus,
    notification.fraudStatus ?? "",
    notification.statusCode,
    notification.grossAmount,
  ].join(":");
  const stored = () =>
    db
      .selectFrom("webhook_events")
      .select(["id", "processed_at", "error"])
      .where("integration_id", "=", integrationId)
      .where("external_event_id", "=", externalId)
      .executeTakeFirst();
  const earlier = await stored();
  if (earlier?.processed_at) return { status: 200, outcome: "duplicate" };
  // The limit per payment counts only new signed notifications: forged ones never reach it, so whoever
  // learns a payment id cannot spend its budget, and a resend of one already stored (a mismatch left
  // for Midtrans to resend) does not either. Midtrans sends a refused notification again.
  if (!earlier && !(await consumeRate(db, "payment_notification_order", payment.id, undefined, now))) return { status: 429, outcome: "rate_limited" };
  const inserted = earlier
    ? undefined
    : await db
        .insertInto("webhook_events")
        .values({
          integration_id: integrationId,
          external_event_id: externalId,
          event_type: notification.transactionStatus.slice(0, 40),
          payload: JSON.stringify(redactMidtransPayload(body)),
          signature_valid: true,
          received_at: now,
        })
        .onConflict((oc) => oc.columns(["integration_id", "external_event_id"]).doNothing())
        .returning("id")
        .executeTakeFirst();
  // Another request may have stored the same notification a moment ago.
  const event = inserted ? { id: inserted.id, processed_at: null, error: null } : (earlier ?? (await stored()));
  if (!event) throw new Error(`midtrans notification ${externalId} was neither stored nor found`);
  if (inserted) {
    trackServer("order.payment_notification_received", { payment_id: payment.id, provider: "midtrans", status: notification.transactionStatus.slice(0, 40) }, paymentActor(payment.id, payment.merchant_id, payment.store_id ?? undefined));
  }
  if (!inserted && event.processed_at) return { status: 200, outcome: "duplicate" };
  // A resend of a notification already found not to match is not reported again.
  const reportedMismatch = !inserted && event.error === MISMATCH;

  const finish = (error: string | null) =>
    db.updateTable("webhook_events").set({ processed_at: now, error }).where("id", "=", event.id).where("integration_id", "=", integrationId).execute();

  // A signed notification for another amount is not trusted to prompt anything; an operator looks at it.
  if (parseMidtransGrossAmount(notification.grossAmount) !== Number(payment.amount)) {
    await finish("amount_mismatch");
    rejected("mismatch", payment.id);
    captureServerError(new Error("Midtrans notification amount does not match the payment"), { service: "order", tags: { area: "payments", payment_id: payment.id } });
    return { status: 200, outcome: "amount_mismatch" };
  }

  try {
    const gateway = gatewayFrom(integrationId, credentials, deps.providerFactory ?? defaultProviderFactory);
    const outcome = payment.device_id
      ? await syncCounterQris(db, gateway, payment.merchant_id, payment.id, "notification", now)
      : await syncPayment(db, gateway, payment.merchant_id, payment.id, "notification", now, { reportMismatch: !reportedMismatch });
    if (outcome === "rejected_mismatch") {
      // Midtrans says the guest paid, but not what this payment asked for. Answering 200 would stop
      // Midtrans resending it while the money sits unmatched, so the event stays unprocessed (the
      // retry reuses this row), keeps the reason, and an operator is told once. It is closed when the
      // payment is settled another way (online.ts closeMismatchEvents).
      if (!reportedMismatch) {
        rejected("mismatch", payment.id);
        await db.updateTable("webhook_events").set({ error: MISMATCH }).where("id", "=", event.id).where("integration_id", "=", integrationId).execute();
        console.error(`midtrans notification for payment ${payment.id} does not match it (amount or transaction); left for Midtrans to resend and for an operator`);
      }
      return { status: 500, outcome };
    }
    await finish(null);
    return { status: 200, outcome };
  } catch (error) {
    // Left unprocessed, so Midtrans's next attempt runs it again.
    await db.updateTable("webhook_events").set({ error: (error as Error).message.slice(0, 500) }).where("id", "=", event.id).execute();
    if (!(error instanceof PaymentProviderError && error.retryable)) captureServerError(error, { service: "order", tags: { area: "payments", payment_id: payment.id } });
    return { status: 500, outcome: "retry" };
  }
}
