import "server-only";
import { createHash } from "node:crypto";
import type { Kysely, Transaction } from "kysely";
import { qontakConfig } from "@/server/crm/providers/qontak";
import { parseQontakInbound, redactQontakInbound, verifyQontakWebhookToken, qontakWebhookSecret } from "@/server/crm/providers/qontak-inbound";
import type { DB } from "@/server/db/types";
import { isLocked, parseActivation } from "./activation";
import { phoneResendState } from "./settings";

type Env = Record<string, string | undefined>;

export type InboundOutcome = "activated" | "not_keyword" | "not_locked" | "ambiguous" | "unknown_merchant" | "other_channel" | "not_customer" | "unrecognised";

export interface InboundResult {
  status: 200 | 401 | 503;
  outcome: InboundOutcome | "duplicate" | "unauthorized" | "not_configured";
}

/**
 * A message from Qontak's inbound webhook (ADR-065, #330). The secret is checked before anything is
 * written, so whoever can reach the address cannot fill the table. Every authenticated event is stored
 * once per message id, redacted, in the same transaction as what it changes; a resend is "duplicate"
 * and changes nothing. The only change it can make is the one ADR-054 allows: AKTIFKAN RINGKASAN from a
 * number locked at exactly one merchant counts as that number's consent and lifts the lock.
 */
export async function handleQontakInbound(db: Kysely<DB>, request: { token: string | null; body: unknown; raw: string }, env: Env = process.env, now = new Date()): Promise<InboundResult> {
  const config = qontakConfig(env);
  if (!config || !qontakWebhookSecret(env)) return { status: 503, outcome: "not_configured" };
  if (!verifyQontakWebhookToken(env, request.token)) return { status: 401, outcome: "unauthorized" };

  const message = parseQontakInbound(request.body);
  const activation = message === null ? null : parseActivation(message.text);
  const keyword = activation !== null;
  // An event without a message id still gets one row: the hash of its body, so a resend is the same row.
  const providerMessageId = message?.providerMessageId ?? `body:${createHash("sha256").update(request.raw).digest("hex")}`;

  return db.transaction().execute(async (trx) => {
    const event = await trx
      .insertInto("whatsapp_inbound_events")
      .values({
        provider: "qontak",
        provider_message_id: providerMessageId,
        from_phone: message?.fromPhone ?? null,
        payload: JSON.stringify(redactQontakInbound(request.body, { keep: keyword ? "text" : null })),
        outcome: "unrecognised",
        received_at: now,
      })
      .onConflict((oc) => oc.columns(["provider", "provider_message_id"]).doNothing())
      .returning("id")
      .executeTakeFirst();
    if (!event) return { status: 200, outcome: "duplicate" } as const;

    const decided = await decide(trx, message, activation, config.channelIntegrationId, now);
    await trx
      .updateTable("whatsapp_inbound_events")
      .set({ outcome: decided.outcome, merchant_id: decided.merchantId, recipient_id: decided.recipientId })
      .where("id", "=", event.id)
      .execute();
    return { status: 200, outcome: decided.outcome } as const;
  });
}

interface Decision {
  outcome: InboundOutcome;
  merchantId: string | null;
  recipientId: string | null;
}

async function decide(
  trx: Transaction<DB>,
  message: ReturnType<typeof parseQontakInbound>,
  activation: ReturnType<typeof parseActivation>,
  channelIntegrationId: string,
  now: Date,
): Promise<Decision> {
  const none = (outcome: InboundOutcome): Decision => ({ outcome, merchantId: null, recipientId: null });
  if (!message) return none("unrecognised");
  // A message to another number connected in the same Qontak account is not ours to read.
  if (message.channelId !== channelIntegrationId) return none("other_channel");
  if (!message.fromCustomer) return none("not_customer");
  if (!activation) return none("not_keyword");

  // The sender number serves every merchant on this deployment, so the phone is looked up across
  // merchants on purpose; each write below is scoped to the row's own merchant.
  const rows = await trx
    .selectFrom("owner_summary_recipients as r")
    .innerJoin("merchants as m", "m.id", "r.merchant_id")
    .select(["r.id", "r.merchant_id", "r.status", "m.slug"])
    .where("r.phone", "=", message.fromPhone)
    .where("r.removed_at", "is", null)
    .where("r.status", "<>", "active")
    .orderBy("r.id")
    .forUpdate("r")
    .execute();
  const locked = [];
  for (const row of rows) {
    const resend = await phoneResendState(trx, row.merchant_id, message.fromPhone);
    if (isLocked({ status: row.status as "pending" | "declined", resend })) locked.push(row);
  }
  if (locked.length === 0) return none("not_locked");
  // The link's text names the merchant (PM decision of 19 Oct 2026); the bare keyword is enough only
  // while the number is locked at one merchant. Nothing is guessed: a slug that matches none of the
  // merchants this number is locked at, or a bare keyword with two of them, changes nothing.
  const chosen = activation.slug === null ? locked : locked.filter((r) => r.slug.toLowerCase() === activation.slug);
  if (chosen.length === 0) return none("unknown_merchant");
  if (chosen.length > 1) return none("ambiguous");

  const [row] = chosen;
  await trx
    .updateTable("owner_summary_recipients")
    .set({ status: "active", answered_at: now, consent_token_hash: null })
    .where("merchant_id", "=", row.merchant_id)
    .where("id", "=", row.id)
    .execute();
  // The number has answered, so a confirmation still waiting to go is no longer needed.
  await trx
    .updateTable("owner_summary_messages")
    .set({ status: "failed", error: "Penerima sudah menjawab sebelum pesan terkirim." })
    .where("merchant_id", "=", row.merchant_id)
    .where("recipient_id", "=", row.id)
    .where("kind", "=", "consent")
    .where("status", "=", "queued")
    .execute();
  return { outcome: "activated", merchantId: row.merchant_id, recipientId: row.id };
}

/** How long a raw inbound event is kept, and a consent record after its number stops (PM decision of 19 Oct 2026). */
export const INBOUND_RETENTION_DAYS = 90;

/**
 * Retention for inbound WhatsApp events (ADR-065), run from the CRM tick:
 * - an event that changed nothing is deleted after 90 days;
 * - an activation keeps its consent record (number, merchant, recipient, when, and the provider's
 *   message id) but loses the raw body after 90 days;
 * - that record is deleted 90 days after the number stopped receiving summaries (removed, or declined
 *   later). While the number still receives them, it stays.
 */
export async function pruneInboundEvents(db: Kysely<DB>, now = new Date()): Promise<{ deleted: number; trimmed: number }> {
  const cutoff = new Date(now.getTime() - INBOUND_RETENTION_DAYS * 86_400_000);
  const unused = await db.deleteFrom("whatsapp_inbound_events").where("outcome", "<>", "activated").where("received_at", "<", cutoff).executeTakeFirst();
  const stopped = await db
    .deleteFrom("whatsapp_inbound_events as e")
    .using("owner_summary_recipients as r")
    .whereRef("r.merchant_id", "=", "e.merchant_id")
    .whereRef("r.id", "=", "e.recipient_id")
    .where("e.outcome", "=", "activated")
    .where((eb) =>
      eb.or([
        eb("r.removed_at", "<", cutoff),
        eb.and([eb("r.status", "<>", "active"), eb("r.answered_at", "<", cutoff), eb("r.answered_at", ">", eb.ref("e.received_at"))]),
      ]),
    )
    .executeTakeFirst();
  const trimmed = await db
    .updateTable("whatsapp_inbound_events")
    .set({ payload: null })
    .where("outcome", "=", "activated")
    .where("received_at", "<", cutoff)
    .where("payload", "is not", null)
    .executeTakeFirst();
  return { deleted: Number(unused.numDeletedRows) + Number(stopped.numDeletedRows), trimmed: Number(trimmed.numUpdatedRows) };
}
