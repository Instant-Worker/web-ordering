import { firstNameOrKak } from "@/lib/crm/fill-message";
import { senderNameForCustomer } from "@/server/crm/sender-names";
import { recordConsent } from "@/server/crm/customers";
import {
  CONSENT_WHICH_REPLY,
  UNREGISTERED_REPLY,
  consentExpiredReply,
  consentNoStrukReply,
  consentThanksReply,
  type ReplyMode,
} from "../replies";
import { LIST_MINUTES, REPLY_OPTIONS, crm, resolve, say, silent, type Answer, type Ctx, type Member } from "./guest";

/*
 * YA (ADR-091, #745 part e). A struk that asked "Mau terima kabar dari {cabang}? Balas YA." is a
 * `crm_messages` row with `consent_ask`. A YA answers it only within 24 hours of that struk, on the same
 * number the struk came from (the channel), and for exactly one merchant. Two merchants: nothing is
 * guessed; the guest names the cabang once more, and a wrong name is asked again once, then left
 * (PM CRM, 3 Nov). No struk to answer, or one older than 24 hours, records nothing and gets BANTUAN's list.
 * The consent is a row of `crm_consents` with the struk's id and the channel; it is a request for
 * consent, not an offer, so the asking line breaks no rule of ADR-071.
 */

export const CONSENT_HOURS = 24;
const BRANCH_KINDS = ["consent_branch", "consent_branch_retry"] as const;
export const isConsentKind = (kind: string) => (BRANCH_KINDS as readonly string[]).includes(kind);

interface Ask {
  member: Member;
  messageId: string;
  sentAt: Date;
}

/** The struk asks a YA can still answer: sent through this number in the last 24 hours, not withdrawn since, merchant's switch on. One per merchant, the latest. */
async function openAsks(ctx: Ctx, members: readonly Member[]): Promise<Ask[]> {
  const { trx, channel, message, now } = ctx;
  if (members.length === 0) return [];
  const since = new Date(now.getTime() - CONSENT_HOURS * 3_600_000);
  const rows = await trx
    .selectFrom("crm_messages")
    .select(["id", "merchant_id", "customer_id", "sent_at"])
    .where("consent_ask", "=", true)
    .where("channel", "=", "whatsapp")
    .where("to_address", "=", message.fromPhone)
    .where("channel_id", "=", channel.channelId)
    .where("status", "in", ["sent", "delivered", "read"])
    .where("sent_at", ">=", since)
    .where("merchant_id", "in", members.map((m) => m.merchantId))
    .orderBy("sent_at", "desc")
    .execute();
  const asks: Ask[] = [];
  for (const row of rows) {
    if (asks.some((a) => a.member.merchantId === row.merchant_id)) continue;
    const member = members.find((m) => m.merchantId === row.merchant_id && m.customerId === row.customer_id);
    if (!member || !row.sent_at) continue;
    // A YA after BERHENTI with no new struk is ignored (Q-CRM-09): the latest word on consent must not be a withdrawal made after the struk.
    const current = await trx
      .selectFrom("crm_consents")
      .select(["granted", "recorded_at"])
      .where("merchant_id", "=", row.merchant_id)
      .where("customer_id", "=", row.customer_id)
      .where("channel", "=", "whatsapp")
      .where("purpose", "=", "marketing")
      .orderBy("recorded_at", "desc")
      .orderBy("id", "desc")
      .limit(1)
      .executeTakeFirst();
    if (current && !current.granted && current.recorded_at > row.sent_at) continue;
    asks.push({ member, messageId: row.id, sentAt: row.sent_at });
  }
  return asks;
}

async function clearState(ctx: Ctx): Promise<void> {
  await ctx.trx.deleteFrom("whatsapp_chat_states").where("channel_id", "=", ctx.channel.channelId).where("peer", "=", ctx.message.fromPhone).execute();
}

async function setBranchState(ctx: Ctx, kind: (typeof BRANCH_KINDS)[number], merchantIds: string[]): Promise<void> {
  const { trx, channel, message, now } = ctx;
  const expires = new Date(now.getTime() + LIST_MINUTES * 60_000);
  const options = JSON.stringify(merchantIds);
  await trx
    .insertInto("whatsapp_chat_states")
    .values({ channel_id: channel.channelId, peer: message.fromPhone, kind, options, expires_at: expires, created_at: now })
    .onConflict((oc) => oc.columns(["channel_id", "peer"]).doUpdateSet({ kind, options, expires_at: expires, created_at: now }))
    .execute();
}

/** Writes the consent and says thanks. Nothing is written when the guest already consents (the thanks still goes). */
async function record(ctx: Ctx, ask: Ask): Promise<Answer> {
  const { trx, channel, now } = ctx;
  const { merchantId, customerId } = ask.member;
  const customer = await trx.selectFrom("crm_customers").select("full_name").where("merchant_id", "=", merchantId).where("id", "=", customerId).executeTakeFirst();
  await recordConsent(crm(trx), merchantId, customerId, "whatsapp", true, "whatsapp_reply", null, now, { channelId: channel.channelId, messageId: ask.messageId });
  const branch = await senderNameForCustomer(crm(trx), merchantId, customerId, ctx.names ? await ctx.names(merchantId) : undefined);
  await clearState(ctx);
  return { outcome: "keyword_answered", merchantId, reply: { key: "consent", text: consentThanksReply(firstNameOrKak(customer?.full_name), branch) } };
}

/** YA. */
export async function answerYes(ctx: Ctx): Promise<Answer> {
  const resolved = await resolve(ctx);
  if (resolved.kind === "off") return silent("switch_off");
  if (resolved.kind === "unregistered") return say("unregistered", UNREGISTERED_REPLY);
  const asks = await openAsks(ctx, resolved.members);
  if (asks.length === 0) {
    await clearState(ctx);
    // Never given a struk that asked: the opening line of the design for a number with no struk; an old one: the 24-hour line.
    const ever = await ctx.trx
      .selectFrom("crm_messages")
      .select("id")
      .where("consent_ask", "=", true)
      .where("channel", "=", "whatsapp")
      .where("to_address", "=", ctx.message.fromPhone)
      .where("channel_id", "=", ctx.channel.channelId)
      // The same struk as openAsks reads, of any age: one that failed, or still waits in the queue, was never received.
      // This holds because the sender writes status and sent_at together when it sends; keep them in one update.
      .where("status", "in", ["sent", "delivered", "read"])
      .where("merchant_id", "in", resolved.members.map((m) => m.merchantId))
      .limit(1)
      .executeTakeFirst();
    const reply = ever ? consentExpiredReply : consentNoStrukReply;
    return say("consent_expired", reply(resolved.mode as ReplyMode, REPLY_OPTIONS));
  }
  if (asks.length === 1) return record(ctx, asks[0]);
  await setBranchState(ctx, "consent_branch", asks.map((a) => a.member.merchantId));
  return say("consent_which", CONSENT_WHICH_REPLY);
}

const words = (text: string) => text.toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(Boolean);

/**
 * The cabang the guest names after "Sebut nama cabangnya". Not case sensitive; part of the name is enough:
 * every word typed must be a word of exactly one candidate's name. The first miss asks once more, the second
 * leaves the question (silent). Null when no consent question is open, so the caller carries on.
 */
export async function answerBranchName(ctx: Ctx, text: string): Promise<Answer | null> {
  const { trx, channel, message, now } = ctx;
  const state = await trx.selectFrom("whatsapp_chat_states").selectAll().where("channel_id", "=", channel.channelId).where("peer", "=", message.fromPhone).forUpdate().executeTakeFirst();
  if (!state || !isConsentKind(state.kind) || state.expires_at.getTime() <= now.getTime()) return null;
  const resolved = await resolve(ctx);
  if (resolved.kind !== "members") {
    await clearState(ctx);
    return null;
  }
  const asks = await openAsks(ctx, resolved.members);
  const typed = words(text);
  const named: Ask[] = [];
  if (typed.length > 0) {
    for (const ask of asks) {
      const branch = await senderNameForCustomer(crm(trx), ask.member.merchantId, ask.member.customerId, ctx.names ? await ctx.names(ask.member.merchantId) : undefined);
      const own = new Set(words(branch));
      if (typed.every((w) => own.has(w))) named.push(ask);
    }
  }
  if (named.length === 1) return record(ctx, named[0]);
  if (state.kind === "consent_branch") {
    await setBranchState(ctx, "consent_branch_retry", asks.map((a) => a.member.merchantId));
    return say("consent_which", CONSENT_WHICH_REPLY);
  }
  await clearState(ctx);
  return silent("not_keyword");
}
