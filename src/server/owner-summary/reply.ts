import "server-only";
import { createHash } from "node:crypto";
import type { Kysely, Transaction } from "kysely";
import { qontakConfig } from "@/server/crm/providers/qontak";
import { parseQontakInbound, redactQontakInbound, verifyQontakWebhookToken, qontakWebhookSecret } from "@/server/crm/providers/qontak-inbound";
import type { DB } from "@/server/db/types";
import { isActivationKeyword, isLocked } from "./activation";
import { phoneResendState } from "./settings";

type Env = Record<string, string | undefined>;

export type InboundOutcome = "activated" | "not_keyword" | "not_locked" | "ambiguous" | "other_channel" | "not_customer" | "unrecognised";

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
  const keyword = message !== null && isActivationKeyword(message.text);
  // An event without a message id still gets one row: the hash of its body, so a resend is the same row.
  const providerMessageId = message?.providerMessageId ?? `body:${createHash("sha256").update(request.raw).digest("hex")}`;

  return db.transaction().execute(async (trx) => {
    const event = await trx
      .insertInto("whatsapp_inbound_events")
      .values({
        provider: "qontak",
        provider_message_id: providerMessageId,
        from_phone: message?.fromPhone ?? null,
        payload: JSON.stringify(redactQontakInbound(request.body, keyword)),
        outcome: "unrecognised",
        received_at: now,
      })
      .onConflict((oc) => oc.columns(["provider", "provider_message_id"]).doNothing())
      .returning("id")
      .executeTakeFirst();
    if (!event) return { status: 200, outcome: "duplicate" } as const;

    const decided = await decide(trx, message, keyword, config.channelIntegrationId, now);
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
  keyword: boolean,
  channelIntegrationId: string,
  now: Date,
): Promise<Decision> {
  const none = (outcome: InboundOutcome): Decision => ({ outcome, merchantId: null, recipientId: null });
  if (!message) return none("unrecognised");
  // A message to another number connected in the same Qontak account is not ours to read.
  if (message.channelId !== channelIntegrationId) return none("other_channel");
  if (!message.fromCustomer) return none("not_customer");
  if (!keyword) return none("not_keyword");

  // The sender number serves every merchant on this deployment, so the phone is looked up across
  // merchants on purpose; each write below is scoped to the row's own merchant.
  const rows = await trx
    .selectFrom("owner_summary_recipients")
    .select(["id", "merchant_id", "status"])
    .where("phone", "=", message.fromPhone)
    .where("removed_at", "is", null)
    .where("status", "<>", "active")
    .orderBy("id")
    .forUpdate()
    .execute();
  const locked = [];
  for (const row of rows) {
    const resend = await phoneResendState(trx, row.merchant_id, message.fromPhone);
    if (isLocked({ status: row.status as "pending" | "declined", resend })) locked.push(row);
  }
  if (locked.length === 0) return none("not_locked");
  // Locked at two merchants: the keyword cannot say which one the person meant, so neither is assumed.
  if (locked.length > 1) return none("ambiguous");

  const [row] = locked;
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
