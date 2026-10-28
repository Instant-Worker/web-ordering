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
 * A confirmation email from Poin saya (#630) matches its request in crm_email_optins and suppresses alike.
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
    const finish = async (outcome: Exclude<EmailEventOutcome, "duplicate">, message?: { id?: string; merchant_id: string }) => {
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
    if (!message) {
      // A confirmation email from Poin saya (#630, ADR-080) is not a crm_messages row; its request is.
      const optIn = await trx
        .selectFrom("crm_email_optins")
        .select(["id", "merchant_id", "customer_id", "address"])
        .where("provider_message_id", "=", parsed.emailId)
        .executeTakeFirst();
      if (!optIn) return finish("unknown_message");
      const scope = { merchant_id: optIn.merchant_id };
      if (parsed.type === "email.delivered") return finish("delivered", scope);
      if (parsed.type === "email.bounced") {
        if (parsed.bounce === "transient") return finish("soft_bounce", scope);
        await suppressAddress(trx, optIn.merchant_id, optIn.address, "hard_bounce", stored.id, now);
        return finish("suppressed", scope);
      }
      await suppressAddress(trx, optIn.merchant_id, optIn.address, "complaint", stored.id, now);
      // The inbox's owner called the confirmation spam: its link stops working, and if the address is
      // already the customer's, email promos stop as for any complaint.
      await trx.updateTable("crm_email_optins").set({ replaced_at: now }).where("id", "=", optIn.id).where("confirmed_at", "is", null).where("replaced_at", "is", null).execute();
      const customerId = await resolveCustomerId(trx, optIn.merchant_id, optIn.customer_id);
      const owned = customerId
        ? await trx
            .selectFrom("crm_identities")
            .select("id")
            .where("merchant_id", "=", optIn.merchant_id)
            .where("customer_id", "=", customerId)
            .where("kind", "=", "email")
            .where("value", "=", optIn.address)
            .executeTakeFirst()
        : undefined;
      if (customerId && owned) await applyConsentRequest(trx, { merchantId: optIn.merchant_id, customerId, channel: "email", action: "withdraw", via: "complaint", now });
      return finish("suppressed", scope);
    }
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
