import "server-only";
import { createHash } from "node:crypto";
import { sql, type Kysely, type Transaction } from "kysely";
import type { HttpTransport } from "@/server/crm/providers/http";
import { openWaConfig } from "@/server/crm/providers/openwa";
import {
  openWaDirectTextChat,
  openWaEventId,
  openWaLidSender,
  openWaMessageTime,
  openWaWebhookSecret,
  parseOpenWaInbound,
  redactOpenWaInbound,
  resolveOpenWaLid,
  verifyOpenWaSignature,
} from "@/server/crm/providers/openwa-inbound";
import type { InboundWhatsAppMessage } from "@/server/crm/providers/whatsapp-inbound";
import type { SenderNames } from "@/server/crm/contracts";
import { crmDb, type CrmTx } from "@/server/crm/db";
import { ProviderError, type MessageSender } from "@/server/crm/sender";
import { queueEmailAfterWhatsApp } from "@/server/crm/messaging";
import { stopReply } from "@/server/crm/wa-guard";
import { touchWhatsAppContact } from "@/server/crm/wa-sender-state";
import { merchantsToStop, stoppedSenderNames, withdrawAllWhatsAppByReply, withdrawWhatsAppPromosByReply, type CancelledPromo, type StopScope } from "@/server/crm/wa-stop";
import type { DB } from "@/server/db/types";
import { consumeRate, consumeRateOnce, type RateKind } from "@/server/limits";
import { isLocked, parseActivation } from "@/server/owner-summary/activation";
import { phoneResendState } from "@/server/owner-summary/settings";
import { chooseSender } from "../choose-sender";
import { resolveChannel, type ChannelContext } from "../channels";
import { answerKeyword, answerNumber, answerOther, type Names } from "./handlers/guest";
import { claimInbound } from "@/server/order/wa/queue";
import { answerBranchName, answerYes } from "./handlers/consent";
import { answerContinue, answerRedeem, answerRewardNumber } from "./handlers/redeem";
import { classify, isOrderCommand, isStopFamily, type Classified } from "./keywords";
import { STOP_UNRECOGNISED_REPLY, stopAllReply } from "./replies";

type Env = Record<string, string | undefined>;

/*
 * The one door for what guests write to our WhatsApp numbers (ADR-091, #745). Order of a
 * `message.received` delivery, each step stopping the ones after it:
 *   signature (before anything is read) → event type → channel → readable body → our own echo → direct
 *   text chat → age → duplicate → keyword class → rate per (channel, sender) → LID → one transaction
 *   with the handlers.
 * The handlers are the BERHENTI family, AKTIFKAN RINGKASAN, and the read keywords POIN, STEMPEL, VOUCHER and
 * BANTUAN with the numbers of an open list (`handlers/guest.ts`, part c). TUKAR, LANJUT and YA (parts d and
 * e) and the order agent (ADR-090) plug into `decide` without changing this order. The router below the entry
 * point gets a `ChannelContext` and never reads the environment.
 */

/** A message older than this, or more than a minute ahead, is dropped (ADR-091). A parameter, not a constant, because ASSUMPTION A1 (which timestamp is the message time) is not yet proved. */
export const INBOUND_MAX_AGE_MS = 5 * 60_000;
const FUTURE_SKEW_MS = 60_000;

export type InboundOutcome =
  | "activated"
  | "promo_stopped"
  | "not_keyword"
  | "not_locked"
  | "ambiguous"
  | "unknown_merchant"
  | "other_channel"
  | "not_customer"
  | "unrecognised"
  | "rate_limited"
  | "stale"
  | "ignored"
  | "keyword_answered"
  | "switch_off";

export interface InboundResult {
  status: 200 | 401 | 503;
  outcome: InboundOutcome | "duplicate" | "unauthorized" | "not_configured";
  /** For a BERHENTI that stopped promos: whether its one reply went out (ADR-071). */
  reply?: "sent" | "failed" | "no_sender";
  /** The message went to the order conversation's queue (ADR-090): that conversation's id, so the caller starts its work after answering the webhook. */
  orderQueued?: string;
}

/** How a BERHENTI is answered: the sender, and each merchant's {{cabang}} names. Absent, no reply is sent. */
export interface StopReplyDeps {
  sender: MessageSender | null;
  senderNames: (merchantId: string) => Promise<SenderNames>;
}

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);
const bodyId = (raw: string) => `body:${createHash("sha256").update(raw).digest("hex")}`;

/**
 * A delivery from OpenWA's webhook (ADR-073, #530), signed with HMAC-SHA256 over the raw body. Nothing
 * is written before the signature holds, and every signed message is stored once. Events other than an
 * incoming message (delivery acks, session status) are acknowledged without a row. A sender addressed by
 * LID is resolved to its phone through OpenWA first (#563), and stays unrecognised when OpenWA cannot say.
 */
export async function handleOpenWaInbound(
  db: Kysely<DB>,
  request: { signature: string | null; body: unknown; raw: string },
  env: Env = process.env,
  now = new Date(),
  replyDeps?: StopReplyDeps,
  transport?: HttpTransport,
  maxAgeMs = INBOUND_MAX_AGE_MS,
): Promise<InboundResult> {
  if (!openWaConfig(env) || !openWaWebhookSecret(env)) return { status: 503, outcome: "not_configured" };
  if (!verifyOpenWaSignature(env, request.raw, request.signature)) return { status: 401, outcome: "unauthorized" };
  const body = request.body;
  if (!isRecord(body) || body.event !== "message.received") return { status: 200, outcome: "ignored" };
  const sessionId = typeof body.sessionId === "string" ? body.sessionId.trim().slice(0, 200) : "";
  const channel = sessionId ? await resolveChannel(db, sessionId, env) : null;
  return routeMessage(db, channel, { body, raw: request.raw }, { now, replyDeps, transport, env, maxAgeMs });
}

interface RouteOptions {
  now: Date;
  replyDeps?: StopReplyDeps;
  transport?: HttpTransport;
  env: Env;
  maxAgeMs: number;
}

/** What is stored about one message, whatever the router decided. */
interface EventRow {
  providerMessageId: string;
  message: InboundWhatsAppMessage | null;
  payload: unknown;
  channelId: string | null;
  now: Date;
}

async function insertEvent(q: Kysely<DB> | Transaction<DB>, row: EventRow, outcome: InboundOutcome): Promise<string | undefined> {
  const event = await q
    .insertInto("whatsapp_inbound_events")
    .values({
      provider: "openwa",
      provider_message_id: row.providerMessageId,
      from_phone: row.message?.fromPhone ?? null,
      payload: JSON.stringify(row.payload),
      outcome,
      channel_id: row.channelId,
      received_at: row.now,
    })
    // No target: it holds for the per-channel index (0118) and, until it is dropped, the old two-column constraint.
    .onConflict((oc) => oc.doNothing())
    .returning("id")
    .executeTakeFirst();
  return event?.id;
}

export async function routeMessage(db: Kysely<DB>, channel: ChannelContext | null, input: { body: Record<string, unknown>; raw: string }, options: RouteOptions): Promise<InboundResult> {
  const { body, raw } = input;
  const { now } = options;
  const data = isRecord(body.data) ? body.data : {};
  const text = typeof data.body === "string" ? data.body : "";
  const row: EventRow = { providerMessageId: openWaEventId(body) ?? bodyId(raw), message: parseOpenWaInbound(body), payload: null, channelId: channel?.channelId ?? null, now };
  const lid = openWaLidSender(body);
  const keyword = parseActivation(text) !== null;
  const cls = classify(text);
  const stopFamily = !keyword && isStopFamily(cls);
  const redacted = (message: InboundWhatsAppMessage | null) => redactOpenWaInbound(body, message, { keep: keyword ? "text" : null });
  /** Stores the message with the outcome it ended in; a resend of it is "duplicate". */
  const end = async (outcome: InboundOutcome): Promise<InboundResult> => {
    row.payload = redacted(row.message);
    return (await insertEvent(db, row, outcome)) ? { status: 200, outcome } : { status: 200, outcome: "duplicate" };
  };

  // A message to a session that is not one of our channels is not ours to read.
  if (!channel) return end(row.message || lid ? "other_channel" : "unrecognised");
  // Nothing to answer: no phone and no LID (a group's id, a body without a sender). Kept once, to check the real shape.
  if (!row.message && !lid) return end("unrecognised");
  // Our own sends, echoed back, never count as a guest. OpenWA sends no `direction` (#596), so only `fromMe` or an outgoing one vetoes.
  if (data.fromMe === true || data.direction === "outgoing") return end("not_customer");
  // A blocked or never-scanned number is not read (QA F3 on #761); BERHENTI is still applied, as a guest's right, and answered from the other number.
  if ((channel.state === "blocked" || channel.state === "pending") && !stopFamily) return end("ignored");
  // channel.phone is the deployment sender number, filled by resolveChannel (#1158); without it the echo test below stays inert.
  if (!openWaDirectTextChat(body) || (row.message && row.message.fromPhone === channel.phone)) return end("ignored");

  // A signed body can be captured and sent again; the age stops it. Withdrawing consent is safe to repeat, so it is still applied, but not answered.
  const sent = openWaMessageTime(body);
  const stale = !sent || now.getTime() - sent.getTime() > options.maxAgeMs || sent.getTime() - now.getTime() > FUTURE_SKEW_MS;
  if (stale && !stopFamily) return end("stale");

  // A resend must not spend the sender's rate; the unique key still decides at the insert below.
  const seen = await db.selectFrom("whatsapp_inbound_events").select("id").where("provider", "=", "openwa").where("provider_message_id", "=", row.providerMessageId).where(sql<boolean>`channel_id IS NOT DISTINCT FROM ${row.channelId}`).executeTakeFirst();
  if (seen) return { status: 200, outcome: "duplicate" };

  // Known: a minute token stays spent when the hour refuses, so a sender at the hourly limit loses one minute's allowance per retry.
  // Counted per (channel, sender) before a LID is looked up, so a flood from LIDs does not each wait for OpenWA.
  if (!stopFamily) {
    const subject = `${channel.channelId}:${String(data.from)}`;
    if (!(await consumeRate(db, "wa_inbound_minute", subject, undefined, now)) || !(await consumeRate(db, "wa_inbound_hour", subject, undefined, now))) return end("rate_limited");
  }

  if (lid) {
    const phone = await resolveOpenWaLid(channel.config, lid, options.transport, now.getTime());
    // A trace for "my reply did nothing": the row stays unrecognised and OpenWA does not redeliver.
    if (!phone) console.warn("openwa LID sender not resolved, stored as unrecognised", { sessionId: channel.sessionId, lid });
    row.message = parseOpenWaInbound(body, phone);
    if (!row.message) return end("unrecognised");
  }

  const message = row.message!;
  const activation = parseActivation(message.text);
  // The text of a message is classified again after a LID resolved: the body is the same, so the class is.
  row.payload = redacted(message);
  const replying = !stale && options.replyDeps !== undefined;
  const recorded = await db.transaction().execute(async (trx) => {
    const id = await insertEvent(trx, row, "unrecognised");
    if (!id) return { result: { status: 200, outcome: "duplicate" } as InboundResult, reply: null, cancelled: [] as CancelledPromo[] };
    // A real guest wrote to our number: from now on it may be sent a promo (ADR-071).
    if (message.fromCustomer) await touchWhatsAppContact(trx as unknown as CrmTx, message.fromPhone, now);
    const decided = await decide(trx, channel, message, { cls, stopFamily, activation, now, replying, names: options.replyDeps?.senderNames });
    await trx
      .updateTable("whatsapp_inbound_events")
      .set({ outcome: decided.outcome, merchant_id: decided.merchantId, recipient_id: decided.recipientId })
      .where("id", "=", id)
      .execute();
    return { result: { status: 200, outcome: decided.outcome, ...(decided.orderQueued ? { orderQueued: decided.orderQueued } : {}) } as InboundResult, reply: decided.reply ? { id, to: message.fromPhone, ...decided.reply } : null, cancelled: decided.cancelled ?? [] };
  });
  // A promo cancelled by BERHENTI under "WhatsApp, lalu email" tries its email, as the dispatcher does for a withdrawn consent (#540).
  for (const promo of recorded.cancelled) if (promo.automationId) await queueEmailAfterWhatsApp(crmDb(db), promo.merchantId, promo.id, now);
  if (!recorded.reply || !options.replyDeps) return recorded.result;
  const reply = recorded.reply;
  // A notice goes once a day to one sender; a reply that cannot be sent gives the day's notice back.
  const spend = reply.once ? await consumeRateOnce(db, reply.once, `${channel.channelId}:${reply.to}`, reply.id, undefined, now) : null;
  if (spend && !spend.allowed) return recorded.result;
  let status: "sent" | "failed" | "no_sender" | "capped";
  // 300 answers a day per sending number (spec 06, an assumption to review); the BERHENTI family is never held back (D7).
  if (!reply.exempt && !(await consumeRate(db, "wa_reply_day", channel.channelId, undefined, now))) {
    status = "capped";
  } else {
    // The answer goes back on the number the guest wrote to when it is up, else on Servana's (ADR-091).
    const merchantId = channel.scope.kind === "merchant" ? channel.scope.merchantId : null;
    // No guard on a keyword reply: it is one transactional message per keyword, and the daily cap holds it (ADR-091).
    const chosen = await chooseSender(db, { merchantId, purpose: "transactional", kind: "keyword_reply", now, replyTo: channel.channelId }, { shared: { sender: options.replyDeps.sender, guard: null }, env: options.env, transport: options.transport });
    status = await sendReply(chosen.ok ? chosen.sender : null, reply);
    if (status !== "sent") await spend?.release();
  }
  await db.updateTable("whatsapp_inbound_events").set({ reply_key: reply.key, reply_status: status }).where("id", "=", reply.id).execute();
  return { ...recorded.result, reply: status === "capped" ? undefined : status };
}

/**
 * One answer to a guest (system text, never a promo). It goes after the state is stored, so a failed send
 * never undoes a withdrawal. A resent delivery is "duplicate" before this point, so the guest is answered
 * once; the event id is the provider's idempotency key for a retried send.
 */
async function sendReply(sender: MessageSender | null, reply: { id: string; to: string; text: string }): Promise<"sent" | "failed" | "no_sender"> {
  if (!sender?.channels.includes("whatsapp")) return "no_sender";
  try {
    await sender.send({ id: reply.id, channel: "whatsapp", to: reply.to, subject: null, body: reply.text, purpose: "transactional", providerTemplateName: null });
    return "sent";
  } catch (error) {
    console.error("keyword reply was not sent", error instanceof ProviderError ? error.message : error);
    return "failed";
  }
}

interface Decision {
  outcome: InboundOutcome;
  merchantId: string | null;
  recipientId: string | null;
  /** The one answer, if any. `once` spends a once-a-day allowance; `exempt` skips the daily cap. */
  reply?: { key: string; text: string; once?: RateKind; exempt?: boolean } | null;
  /** Promos a BERHENTI cancelled. */
  cancelled?: CancelledPromo[];
  /** The message was stored for the order conversation (its id), which answers it later. */
  orderQueued?: string;
}

interface DecideInput {
  cls: Classified;
  stopFamily: boolean;
  activation: ReturnType<typeof parseActivation>;
  now: Date;
  /** Whether an answer can go out at all: not for an old message, and not without reply dependencies. */
  replying: boolean;
  names: Names;
}

/**
 * The handlers, in their fixed order: the BERHENTI family, then AKTIFKAN RINGKASAN, then the read
 * keywords and the numbers of an open list (each checks the merchant's switch, D6), and last the unknown
 * word notice. TUKAR and LANJUT are in handlers/redeem.ts and YA is still part e of #745; the next parts add one place for the order commands of ADR-090 (STAF is read at any time; BENAR, GANTI,
 * TAMBAH and BATAL only while the guest's number has an open draft or an unpaid order, otherwise they
 * pass on) before the notice. YA stays CRM's.
 */
async function decide(trx: Transaction<DB>, channel: ChannelContext, message: InboundWhatsAppMessage, input: DecideInput): Promise<Decision> {
  const { cls, activation, now, replying, names } = input;
  const none = (outcome: InboundOutcome): Decision => ({ outcome, merchantId: null, recipientId: null });
  if (!message.fromCustomer) return none("not_customer");
  if (!activation && input.stopFamily) {
    const all = cls.kind === "keyword" && cls.id === "stop_all";
    const scope: StopScope = channel.scope.kind === "merchant" ? { kind: "merchant", merchantId: channel.scope.merchantId } : { kind: "shared", channelId: channel.channelId };
    // Which merchants a BERHENTI withdraws is decided in one place (D14); the lookup crosses merchants on purpose on the shared number.
    const merchantIds = await merchantsToStop(trx as unknown as CrmTx, scope, message.fromPhone, now);
    if (merchantIds.length === 0) {
      // Nobody this number can have meant: told once a day, and nothing is changed.
      return { ...none("unrecognised"), reply: replying ? { key: "stop_unknown", text: STOP_UNRECOGNISED_REPLY, once: "wa_unknown_stop", exempt: true } : null };
    }
    const withdrawn = all
      ? await withdrawAllWhatsAppByReply(trx as unknown as CrmTx, message.fromPhone, now, merchantIds)
      : await withdrawWhatsAppPromosByReply(trx as unknown as CrmTx, message.fromPhone, now, merchantIds);
    const merchants = [...new Set(withdrawn.stopped.map((s) => s.merchantId))];
    // The reply's text is settled with the consent it reports; it is sent after the commit.
    let text: string | null = null;
    if (replying && all && names) {
      // Every cabang of the set is named, also on a repeat that moved nothing (PM CRM and design, 3 Nov).
      const customers = await trx.selectFrom("crm_identities").select(["merchant_id", "customer_id"]).where("kind", "=", "phone").where("value", "=", message.fromPhone).where("merchant_id", "in", merchantIds).orderBy("merchant_id").execute();
      text = stopAllReply(await stoppedSenderNames(trx as unknown as CrmTx, customers.map((c) => ({ merchantId: c.merchant_id, customerId: c.customer_id })), names));
    } else if (replying && withdrawn.stopped.length && names) text = stopReply(await stoppedSenderNames(trx as unknown as CrmTx, withdrawn.stopped, names));
    return { outcome: "promo_stopped", merchantId: merchants.length === 1 ? merchants[0] : null, recipientId: null, reply: text ? { key: all ? "stop_all" : "stop", text, exempt: true } : null, cancelled: withdrawn.cancelled };
  }
  if (!activation) {
    // The order conversation (ADR-090) comes after the CRM keywords and before the notice for an unknown word. A bare number is its own only while
    // its own question is open (`awaiting`); otherwise the number belongs to the CRM's open list.
    // It answers later, from its queue, so it does not depend on `replying`; whether the message is its own is decided here, in this transaction.
    // YA goes to the conversation only to answer Kak Servi's offer, which `claimInbound` checks; any other YA stays the CRM's.
    if (isOrderCommand(cls) || cls.kind === "other" || cls.kind === "number" || (cls.kind === "keyword" && cls.id === "yes")) {
      const claimed = await claimInbound(trx, { channelId: channel.channelId, channelMerchantId: channel.scope.kind === "merchant" ? channel.scope.merchantId : null, peer: message.fromPhone, text: message.text, cls, now });
      if (claimed) return { outcome: "keyword_answered", merchantId: claimed.merchantId, recipientId: null, reply: null, orderQueued: claimed.conversationId };
    }
    if (!replying) return none("not_keyword");
    const ctx = { trx, channel, message, now, names };
    // An order command with no conversation of its own to answer it is a word like any other: it must not reach `answerKeyword`.
    const word = cls.kind === "keyword" && !isOrderCommand(cls) ? cls.id : null;
    const answer =
      word === "redeem"
        ? await answerRedeem(ctx)
        : word === "continue"
          ? await answerContinue(ctx)
          : word === "yes"
            ? await answerYes(ctx)
          : word !== null && word !== "stop" && word !== "stop_all"
            ? await answerKeyword(ctx, word)
            : cls.kind === "number"
              ? await answerNumber(ctx, cls.value, answerRewardNumber)
              : (await answerBranchName(ctx, message.text)) ?? (await answerOther(ctx));
    return { outcome: answer.outcome, merchantId: answer.merchantId, recipientId: null, reply: answer.reply };
  }

  // A merchant's own number serves that merchant only; the shared one serves every merchant. On the
  // shared number the phone is looked up across merchants on purpose; each write below is scoped to the row's own merchant.
  const only = channel.scope.kind === "merchant" ? channel.scope.merchantId : null;
  const rows = await trx
    .selectFrom("owner_summary_recipients as r")
    .innerJoin("merchants as m", "m.id", "r.merchant_id")
    .select(["r.id", "r.merchant_id", "r.status", "m.slug"])
    .where("r.phone", "=", message.fromPhone)
    .where("r.removed_at", "is", null)
    .where("r.status", "<>", "active")
    .$if(only !== null, (qb) => qb.where("r.merchant_id", "=", only!))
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
