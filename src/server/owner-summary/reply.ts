import "server-only";
import { createHash } from "node:crypto";
import type { Kysely, Transaction } from "kysely";
import { openWaConfig } from "@/server/crm/providers/openwa";
import { openWaWebhookSecret, parseOpenWaInbound, redactOpenWaInbound, verifyOpenWaSignature } from "@/server/crm/providers/openwa-inbound";
import { qontakConfig } from "@/server/crm/providers/qontak";
import {
  parseQontakInbound,
  redactQontakInbound,
  verifyQontakWebhookToken,
  qontakWebhookSecret,
  type InboundWhatsAppMessage,
} from "@/server/crm/providers/qontak-inbound";
import type { DB } from "@/server/db/types";
import type { SenderNames } from "@/server/crm/contracts";
import type { CrmTx } from "@/server/crm/db";
import { ProviderError, type MessageSender } from "@/server/crm/sender";
import { isStopKeyword, stopReply } from "@/server/crm/wa-guard";
import { stoppedSenderNames, withdrawWhatsAppPromosByReply, type StoppedPromo } from "@/server/crm/wa-stop";
import { isLocked, parseActivation } from "./activation";
import { phoneResendState } from "./settings";

type Env = Record<string, string | undefined>;

export type InboundOutcome = "activated" | "promo_stopped" | "not_keyword" | "not_locked" | "ambiguous" | "unknown_merchant" | "other_channel" | "not_customer" | "unrecognised";

export interface InboundResult {
  status: 200 | 401 | 503;
  outcome: InboundOutcome | "duplicate" | "unauthorized" | "not_configured" | "ignored";
  /** For a BERHENTI that stopped promos: whether its one reply went out (ADR-071). */
  reply?: "sent" | "failed" | "no_sender";
}

/** How a BERHENTI is answered: the sender, and each merchant's {{cabang}} names. Absent, no reply is sent. */
export interface StopReplyDeps {
  sender: MessageSender | null;
  senderNames: (merchantId: string) => Promise<SenderNames>;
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
  const keyword = message !== null && parseActivation(message.text) !== null;
  return recordInbound(db, {
    provider: "qontak",
    message,
    // An event without a message id still gets one row: the hash of its body, so a resend is the same row.
    providerMessageId: message?.providerMessageId ?? bodyId(request.raw),
    payload: redactQontakInbound(request.body, { keep: keyword ? "text" : null }),
    channelId: config.channelIntegrationId,
    now,
  });
}

/**
 * A delivery from OpenWA's webhook (ADR-073, #530), signed with HMAC-SHA256 over the raw body. Same
 * rules as Qontak's: nothing is written before the signature holds, every signed event is stored once,
 * and only the activation keyword changes anything. Events other than an incoming message (delivery
 * acks, session status) are acknowledged without a row.
 */
export async function handleOpenWaInbound(
  db: Kysely<DB>,
  request: { signature: string | null; body: unknown; raw: string },
  env: Env = process.env,
  now = new Date(),
  replyDeps?: StopReplyDeps,
): Promise<InboundResult> {
  const config = openWaConfig(env);
  if (!config || !openWaWebhookSecret(env)) return { status: 503, outcome: "not_configured" };
  if (!verifyOpenWaSignature(env, request.raw, request.signature)) return { status: 401, outcome: "unauthorized" };
  const event = typeof request.body === "object" && request.body !== null ? (request.body as { event?: unknown }).event : undefined;
  if (event !== "message.received") return { status: 200, outcome: "ignored" };

  const message = parseOpenWaInbound(request.body);
  const keyword = message !== null && parseActivation(message.text) !== null;
  return recordInbound(db, {
    provider: "openwa",
    message,
    providerMessageId: message?.providerMessageId ?? bodyId(request.raw),
    payload: redactOpenWaInbound(request.body, message, { keep: keyword ? "text" : null }),
    channelId: config.sessionId,
    now,
    replyDeps,
  });
}

const bodyId = (raw: string) => `body:${createHash("sha256").update(raw).digest("hex")}`;

/** Stores one authenticated event and applies it, in one transaction; a resend is "duplicate". */
async function recordInbound(
  db: Kysely<DB>,
  input: {
    provider: "qontak" | "openwa";
    message: InboundWhatsAppMessage | null;
    providerMessageId: string;
    payload: unknown;
    channelId: string;
    now: Date;
    replyDeps?: StopReplyDeps;
  },
): Promise<InboundResult> {
  const { message, now } = input;
  const activation = message === null ? null : parseActivation(message.text);
  const recorded = await db.transaction().execute(async (trx) => {
    const event = await trx
      .insertInto("whatsapp_inbound_events")
      .values({
        provider: input.provider,
        provider_message_id: input.providerMessageId,
        from_phone: message?.fromPhone ?? null,
        payload: JSON.stringify(input.payload),
        outcome: "unrecognised",
        received_at: now,
      })
      .onConflict((oc) => oc.columns(["provider", "provider_message_id"]).doNothing())
      .returning("id")
      .executeTakeFirst();
    if (!event) return { result: { status: 200, outcome: "duplicate" } as InboundResult, reply: null };

    const decided = await decide(trx, message, activation, input.channelId, now);
    await trx
      .updateTable("whatsapp_inbound_events")
      .set({ outcome: decided.outcome, merchant_id: decided.merchantId, recipient_id: decided.recipientId })
      .where("id", "=", event.id)
      .execute();
    const stopped = decided.stopped ?? [];
    // The reply's text is settled with the consent it reports; it is sent after the commit.
    const replyText = stopped.length && input.replyDeps ? stopReply(await stoppedSenderNames(trx as unknown as CrmTx, stopped, input.replyDeps.senderNames)) : null;
    return { result: { status: 200, outcome: decided.outcome } as InboundResult, reply: replyText && message ? { id: event.id, to: message.fromPhone, text: replyText } : null };
  });
  if (!recorded.reply || !input.replyDeps) return recorded.result;
  return { ...recorded.result, reply: await sendStopReply(input.replyDeps.sender, recorded.reply) };
}

/**
 * The one answer to BERHENTI (system text, never a promo). It goes after the consent is stored, so a
 * failed send never undoes the withdrawal. A resent delivery is "duplicate" before this point, so the
 * guest is answered once; the event id is the provider's idempotency key for a retried send.
 */
async function sendStopReply(sender: MessageSender | null, reply: { id: string; to: string; text: string }): Promise<"sent" | "failed" | "no_sender"> {
  if (!sender?.channels.includes("whatsapp")) return "no_sender";
  try {
    await sender.send({ id: reply.id, channel: "whatsapp", to: reply.to, subject: null, body: reply.text, purpose: "transactional", providerTemplateName: null });
    return "sent";
  } catch (error) {
    console.error("BERHENTI reply was not sent", error instanceof ProviderError ? error.message : error);
    return "failed";
  }
}

interface Decision {
  outcome: InboundOutcome;
  merchantId: string | null;
  recipientId: string | null;
  /** The customers whose WhatsApp promos a BERHENTI stopped. */
  stopped?: StoppedPromo[];
}

async function decide(
  trx: Transaction<DB>,
  message: InboundWhatsAppMessage | null,
  activation: ReturnType<typeof parseActivation>,
  channelId: string,
  now: Date,
): Promise<Decision> {
  const none = (outcome: InboundOutcome): Decision => ({ outcome, merchantId: null, recipientId: null });
  if (!message) return none("unrecognised");
  // A message to another number on the same Qontak account or OpenWA gateway is not ours to read.
  if (message.channelId !== channelId) return none("other_channel");
  if (!message.fromCustomer) return none("not_customer");
  if (!activation && isStopKeyword(message.text)) {
    const stopped = await withdrawWhatsAppPromosByReply(trx as unknown as CrmTx, message.fromPhone, now);
    const merchants = [...new Set(stopped.map((s) => s.merchantId))];
    return { outcome: "promo_stopped", merchantId: merchants.length === 1 ? merchants[0] : null, recipientId: null, stopped };
  }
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
