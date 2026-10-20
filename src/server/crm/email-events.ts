import { resolveCustomerId } from "./customers";
import { inTransaction, type CrmConn } from "./db";
import { suppressAddress } from "./email-suppression";
import { parseResendEvent, redactResendEvent } from "./providers/resend-webhook";
import { applyConsentRequest } from "./unsubscribe";

/*
 * What Resend tells us about emails CRM sent (#535). Called only after the signature was verified.
 * Every event is stored once per Svix id, redacted, in the same transaction as what it changes:
 * - delivered: the message moves from sent to delivered;
 * - a permanent bounce, or one whose type cannot be read: the address is suppressed for every email at
 *   that merchant and the message fails. A transient bounce changes nothing; Resend retries it;
 * - a complaint: the address is suppressed for promos and the customer's email promo consent is
 *   withdrawn, logged as `complaint`.
 * The merchant comes from the message the event names, never from the body.
 */

export type EmailEventOutcome = "duplicate" | "delivered" | "suppressed" | "soft_bounce" | "unknown_message" | "ignored" | "unrecognised";

/** Events are kept 90 days, like inbound WhatsApp events (ADR-065). */
export const EMAIL_EVENT_RETENTION_DAYS = 90;

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);

export async function applyResendWebhook(db: CrmConn, input: { eventId: string; body: unknown; now: Date }): Promise<EmailEventOutcome> {
  const { eventId, body, now } = input;
  const parsed = parseResendEvent(body);
  const type = isRecord(body) && typeof body.type === "string" ? body.type.slice(0, 100) : "unknown";
  return inTransaction(db, async (trx) => {
    const stored = await trx
      .insertInto("crm_email_events")
      .values({
        provider: "resend",
        provider_event_id: eventId.slice(0, 200),
        event_type: type,
        provider_message_id: parsed?.emailId ?? null,
        payload: JSON.stringify(redactResendEvent(body)),
        received_at: now,
      })
      .onConflict((oc) => oc.columns(["provider", "provider_event_id"]).doNothing())
      .returning("id")
      .executeTakeFirst();
    if (!stored) return "duplicate";
    const finish = async (outcome: Exclude<EmailEventOutcome, "duplicate">, message?: { id: string; merchant_id: string }) => {
      await trx
        .updateTable("crm_email_events")
        .set({ outcome, merchant_id: message?.merchant_id ?? null, message_id: message?.id ?? null })
        .where("id", "=", stored.id)
        .execute();
      return outcome;
    };

    if (!parsed) return finish(type === "unknown" ? "unrecognised" : "ignored");
    const message = await trx
      .selectFrom("crm_messages")
      .select(["id", "merchant_id", "customer_id", "status", "to_address"])
      .where("channel", "=", "email")
      .where("provider_message_id", "=", parsed.emailId)
      .executeTakeFirst();
    if (!message) return finish("unknown_message");
    const address = message.to_address ?? parsed.to;

    if (parsed.type === "email.delivered") {
      await trx.updateTable("crm_messages").set({ status: "delivered" }).where("id", "=", message.id).where("status", "=", "sent").execute();
      return finish("delivered", message);
    }
    if (parsed.type === "email.bounced") {
      if (parsed.bounce === "transient") return finish("soft_bounce", message);
      await suppressAddress(trx, message.merchant_id, address, "hard_bounce", stored.id, now);
      await trx
        .updateTable("crm_messages")
        .set({ status: "failed", error: "Alamat email menolak pesan (bounce)." })
        .where("id", "=", message.id)
        .where("status", "in", ["sent", "delivered"])
        .execute();
      return finish("suppressed", message);
    }
    await suppressAddress(trx, message.merchant_id, address, "complaint", stored.id, now);
    const customerId = await resolveCustomerId(trx, message.merchant_id, message.customer_id);
    if (customerId) await applyConsentRequest(trx, { merchantId: message.merchant_id, customerId, channel: "email", action: "withdraw", via: "complaint", now });
    return finish("suppressed", message);
  });
}

/** Drops events past the retention; suppressions and consent records stay. */
export async function pruneEmailEvents(db: CrmConn, now: Date): Promise<number> {
  const cutoff = new Date(now.getTime() - EMAIL_EVENT_RETENTION_DAYS * 86_400_000);
  const result = await db.deleteFrom("crm_email_events").where("received_at", "<", cutoff).executeTakeFirst();
  return Number(result.numDeletedRows);
}
