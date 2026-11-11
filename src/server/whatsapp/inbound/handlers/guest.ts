import type { Transaction } from "kysely";
import type { SenderNames } from "@/server/crm/contracts";
import type { CrmTx } from "@/server/crm/db";
import { resolveCustomerId } from "@/server/crm/customers";
import { guestLoyalty } from "@/server/crm/guest";
import { senderNameFor, senderNameForCustomer } from "@/server/crm/sender-names";
import type { InboundWhatsAppMessage } from "@/server/crm/providers/whatsapp-inbound";
import { emailOrderUrl, stampRewardOnSale } from "@/server/crm-bridge";
import type { DB } from "@/server/db/types";
import { splitActive } from "@/server/robot/arms";
import { getRobotSettings } from "@/server/robot/settings";
import type { ChannelContext } from "../../channels";
import type { KeywordId } from "../keywords";
import {
  LIST_EXPIRED_REPLY,
  UNREGISTERED_REPLY,
  helpReply,
  noListReply,
  pickMerchantReply,
  pointsReply,
  rupiah,
  unknownWordReply,
  vouchersReply,
  type PointsView,
  type ReplyMode,
  type ReplyOptions,
  type VoucherLine,
} from "../replies";

/*
 * What a guest gets for POIN, STEMPEL, VOUCHER, BANTUAN, a number from an open list, and a message that
 * is none of these (ADR-091, #745 part c). The number proves nothing (D1): the answer goes back to the
 * number that wrote and holds a first name, points and vouchers, no full number or email, no code. The
 * phone is looked up across merchants only on the shared number, on purpose as ADR-065 does for
 * AKTIFKAN RINGKASAN; every read after it is scoped to the merchant of the row.
 */

/** TUKAR works (part d1): the texts name TUKAR as the design does. */
export const REPLY_OPTIONS: ReplyOptions = { redeem: true };

/**
 * The most merchants one numbered list shows. It is 9, not the 5 lines of MAX_LIST_LINES, for a different
 * reason: the message offers "Balas angka 1-9", and the `options` check of whatsapp_chat_states is
 * BETWEEN 1 AND 9 (migration 0119). The classifier does read "10" as a number (NUMBER in keywords.ts
 * takes one or two digits); it falls to the "outside the list" branch of answerNumber. Keeping the
 * list at 9 means every number the message offers is one the guest can answer. MAX_LIST_LINES
 * (replies.ts) cuts the lines of one voucher message and keeps a single message short; this cuts the
 * choices of one question. A guest at more than 9 merchants sees the first 9; the rest are not offered.
 */
export const MAX_MERCHANTS = 9;

/** How long a numbered list of merchants stays open. */
export const LIST_MINUTES = 10;

export type Names = ((merchantId: string) => Promise<SenderNames>) | undefined;

export interface Answer {
  outcome: "keyword_answered" | "switch_off" | "not_keyword";
  merchantId: string | null;
  reply: { key: string; text: string; /** Spent from a once-a-day allowance, not from the daily cap. */ once?: "wa_unknown_word" } | null;
}

export interface Ctx {
  trx: Transaction<DB>;
  channel: ChannelContext;
  message: InboundWhatsAppMessage;
  now: Date;
  names: Names;
}

export interface Member {
  merchantId: string;
  customerId: string;
  on: boolean;
  mode: ReplyMode;
}

export const crm = (trx: Transaction<DB>) => trx as unknown as CrmTx;
export const silent = (outcome: "switch_off" | "not_keyword", merchantId: string | null = null): Answer => ({ outcome, merchantId, reply: null });
export const say = (key: string, text: string, merchantId: string | null = null): Answer => ({ outcome: "keyword_answered", merchantId, reply: { key, text } });

/** The merchant whose number this is, or null on the shared one. */
export const only = (channel: ChannelContext) => (channel.scope.kind === "merchant" ? channel.scope.merchantId : null);

/**
 * The merchants where this number is an active customer, with each one's switch and mode. Merged
 * customers are followed (`resolveCustomerId`); a merchant whose points programme is off has nothing to
 * tell and is left out.
 */
function membershipsOf(ctx: Ctx): Promise<Member[]> {
  let found = memberships.get(ctx);
  if (!found) {
    found = readMemberships(ctx);
    memberships.set(ctx, found);
  }
  return found;
}

/**
 * One read per message: a handler asks for the memberships more than once (the switch, then who to
 * answer), and the transaction does not change between those asks, so the first answer stands.
 */
const memberships = new WeakMap<Ctx, Promise<Member[]>>();

async function readMemberships(ctx: Ctx): Promise<Member[]> {
  const { trx, message } = ctx;
  const merchantId = only(ctx.channel);
  const rows = await trx
    .selectFrom("crm_identities as i")
    .innerJoin("merchants as m", "m.id", "i.merchant_id")
    .leftJoin("crm_programs as p", "p.merchant_id", "i.merchant_id")
    .leftJoin("crm_customers as c", (join) => join.onRef("c.merchant_id", "=", "i.merchant_id").onRef("c.id", "=", "i.customer_id"))
    .select(["i.merchant_id", "i.customer_id", "c.status as customer_status", "m.name", "p.wa_replies_on", "p.mode", "p.is_active"])
    .where("i.kind", "=", "phone")
    .where("i.value", "=", message.fromPhone)
    .where("m.deleted_at", "is", null)
    .$if(merchantId !== null, (qb) => qb.where("i.merchant_id", "=", merchantId!))
    .orderBy("m.name")
    .orderBy("i.merchant_id")
    .execute();
  const members: Member[] = [];
  const seen = new Set<string>();
  for (const row of rows) {
    if (seen.has(row.merchant_id) || row.is_active === false) continue;
    seen.add(row.merchant_id);
    // The identity's own customer is read in the same query; only a merged one (rare) is followed to the one it became.
    const customerId = row.customer_status === "active" ? row.customer_id : row.customer_status === "merged" ? await resolveCustomerId(crm(trx), row.merchant_id, row.customer_id) : null;
    if (!customerId) continue;
    members.push({ merchantId: row.merchant_id, customerId, on: row.wa_replies_on === true, mode: row.mode === "stamps" ? "stamps" : "points" });
  }
  return members;
}

/** The switch and mode of the merchant a number belongs to, for a sender that is not its customer. */
async function ownProgram(ctx: Ctx, merchantId: string): Promise<{ on: boolean; mode: ReplyMode }> {
  const row = await ctx.trx.selectFrom("crm_programs").select(["wa_replies_on", "mode"]).where("merchant_id", "=", merchantId).executeTakeFirst();
  return { on: row?.wa_replies_on === true, mode: row?.mode === "stamps" ? "stamps" : "points" };
}

export type Resolved =
  | { kind: "off" }
  | { kind: "unregistered"; mode: ReplyMode }
  | { kind: "members"; members: Member[]; mode: ReplyMode };

/**
 * Who the keyword is about. A merchant's own number serves that merchant only; the shared one serves
 * every merchant whose customer this number is and whose switch is on (Q-CRM-15). A switch that is off
 * means silence (D6), never "not registered", so a guest cannot read the switch from the answer.
 */
export function resolve(ctx: Ctx): Promise<Resolved> {
  let found = resolutions.get(ctx);
  if (!found) {
    found = readResolution(ctx);
    resolutions.set(ctx, found);
  }
  return found;
}

const resolutions = new WeakMap<Ctx, Promise<Resolved>>();

async function readResolution(ctx: Ctx): Promise<Resolved> {
  const members = await membershipsOf(ctx);
  const merchantId = only(ctx.channel);
  if (merchantId !== null) {
    const program = await ownProgram(ctx, merchantId);
    if (!program.on) return { kind: "off" };
    return members.length === 0 ? { kind: "unregistered", mode: program.mode } : { kind: "members", members, mode: program.mode };
  }
  if (members.length === 0) return { kind: "unregistered", mode: "points" };
  const enabled = members.filter((m) => m.on);
  if (enabled.length === 0) return { kind: "off" };
  // The mode only picks the words of BANTUAN here (POIN or STEMPEL), since each merchant's own answer
  // is built from its own mode. Across merchants the shared number says STEMPEL only when every
  // merchant that answers is in stamp mode; one points merchant, or a mix, says POIN (STEMPEL is an
  // alias of POIN, so the word works either way). Written in ADR-091, part c.
  return { kind: "members", members: enabled, mode: enabled.every((m) => m.mode === "stamps") ? "stamps" : "points" };
}

/** The branch a points answer is about: the store of the guest's last order, else the first active one (PM CRM, Q8). */
export async function storeOf(ctx: Ctx, member: Member): Promise<string | null> {
  const { trx } = ctx;
  const last = await trx
    .selectFrom("crm_orders")
    .select("store_id")
    .where("merchant_id", "=", member.merchantId)
    .where("customer_id", "=", member.customerId)
    .where("store_id", "is not", null)
    .orderBy("ordered_at", "desc")
    .limit(1)
    .executeTakeFirst();
  if (last?.store_id) return last.store_id;
  const first = await trx
    .selectFrom("stores")
    .select("id")
    .where("merchant_id", "=", member.merchantId)
    .where("is_active", "=", true)
    .where("deleted_at", "is", null)
    .orderBy("created_at")
    .orderBy("id")
    .limit(1)
    .executeTakeFirst();
  return first?.id ?? null;
}

const discountLabel = (v: { name: string; discountType: string; value: number }) =>
  v.discountType === "percent" ? `Diskon ${v.value}%` : v.discountType === "amount" ? `Diskon ${rupiah(v.value)}` : v.name.trim();

/** Points or vouchers of one member, as the guest reads them in "Poin saya", cut down to the small form (kriteria 12). */
async function memberAnswer(ctx: Ctx, member: Member, id: Exclude<KeywordId, "stop" | "stop_all" | "help">): Promise<Answer> {
  const { trx, message, now } = ctx;
  const storeId = await storeOf(ctx, member);
  if (!storeId) return say("unregistered", UNREGISTERED_REPLY);
  const loyalty = await guestLoyalty(crm(trx), { merchantId: member.merchantId, storeId, phone: message.fromPhone, now, rewardOnSale: stampRewardOnSale(trx, member.merchantId, storeId) });
  if (!loyalty.member) return say("unregistered", UNREGISTERED_REPLY);
  const names = ctx.names ? await ctx.names(member.merchantId) : undefined;
  const branch = await senderNameForCustomer(crm(trx), member.merchantId, member.customerId, names);
  const guest = loyalty.member;
  if (id === "vouchers") {
    const lines: VoucherLine[] = guest.vouchers.map((v) => ({ label: discountLabel(v), until: v.expiresAt }));
    return say("vouchers", vouchersReply(branch, lines), member.merchantId);
  }
  const stamps = loyalty.mode === "stamps" && guest.stampCard !== null;
  let rewardName: string | null = null;
  if (stamps) {
    const reward = await trx
      .selectFrom("crm_programs as p")
      .innerJoin("crm_voucher_programs as v", (join) => join.onRef("v.merchant_id", "=", "p.merchant_id").onRef("v.id", "=", "p.stamp_reward_program_id"))
      .select("v.name")
      .where("p.merchant_id", "=", member.merchantId)
      .executeTakeFirst();
    rewardName = reward?.name ?? null;
  }
  const expiring = stamps && guest.nextExpiry && guest.nextExpiry.expiresAt.getTime() - now.getTime() <= 30 * 86_400_000 ? { stamps: guest.nextExpiry.points, on: guest.nextExpiry.expiresAt } : null;
  const view: PointsView = {
    firstName: guest.firstName,
    branch,
    mode: stamps ? "stamps" : "points",
    points: guest.points,
    pointsValue: guest.pointsValue,
    vouchers: guest.vouchers.length,
    card: stamps ? { filled: guest.stampCard!.filled, perCard: guest.stampCard!.perCard, rewardName, expiring } : null,
  };
  return say(stamps ? "stamps" : "points", pointsReply(view, REPLY_OPTIONS), member.merchantId);
}

type Pick = Extract<KeywordId, "points" | "stamps" | "vouchers">;

/** The numbered list as the guest reads it: the merchants' names, and the first name of the first one's customer. */
export async function listText(ctx: Ctx, members: readonly Member[]): Promise<string> {
  const labels: string[] = [];
  for (const m of members) labels.push(ctx.names ? senderNameFor(await ctx.names(m.merchantId), null) : "kami");
  const first = await ctx.trx.selectFrom("crm_customers").select("full_name").where("merchant_id", "=", members[0].merchantId).where("id", "=", members[0].customerId).executeTakeFirst();
  return pickMerchantReply(first?.full_name?.trim().split(/\s+/)[0] || null, labels);
}

/** Opens the list for this sender, for 10 minutes; a new list replaces the old one (one open question per sender). */
export async function openList(ctx: Ctx, members: readonly Member[], kind: "pick_merchant_points" | "pick_merchant_vouchers" | "pick_merchant_redeem"): Promise<string> {
  const { trx, channel, message, now } = ctx;
  const expires = new Date(now.getTime() + LIST_MINUTES * 60_000);
  const options = JSON.stringify(members.map((m) => m.merchantId));
  await trx
    .insertInto("whatsapp_chat_states")
    .values({ channel_id: channel.channelId, peer: message.fromPhone, kind, options, expires_at: expires, created_at: now })
    .onConflict((oc) => oc.columns(["channel_id", "peer"]).doUpdateSet({ kind, options, expires_at: expires, created_at: now }))
    .execute();
  return listText(ctx, members);
}

export const clearList = (ctx: Ctx) => ctx.trx.deleteFrom("whatsapp_chat_states").where("channel_id", "=", ctx.channel.channelId).where("peer", "=", ctx.message.fromPhone).execute();

/**
 * POIN, STEMPEL, VOUCHER, BANTUAN. The router sends only these ids here (the BERHENTI family, AKTIFKAN
 * RINGKASAN and numbers are handled before or beside it), so `id` is "points", "stamps", "vouchers" or
 * "help"; "stop" and "stop_all" never arrive, which `Pick` expresses in the type.
 */
export async function answerKeyword(ctx: Ctx, id: Pick | "help"): Promise<Answer> {
  const resolved = await resolve(ctx);
  if (resolved.kind === "off") return silent("switch_off");
  // BANTUAN is about a merchant when the number is its own or the guest belongs to one only; otherwise to none.
  if (id === "help") return say("help", helpReply(resolved.mode, REPLY_OPTIONS), only(ctx.channel) ?? (resolved.kind === "members" && resolved.members.length === 1 ? resolved.members[0].merchantId : null));
  if (resolved.kind === "unregistered") return say("unregistered", UNREGISTERED_REPLY);
  const { members } = resolved;
  if (members.length === 1) {
    await clearList(ctx);
    return memberAnswer(ctx, members[0], id);
  }
  // Capped so one message stays short (D18) and within the table's check.
  const shown = members.slice(0, MAX_MERCHANTS);
  const text = await openList(ctx, shown, id === "vouchers" ? "pick_merchant_vouchers" : "pick_merchant_points");
  return say("pick_merchant", text);
}

/** A number: the choice from the list this sender has open, once. */
export type OpenState = { kind: string; options: unknown };
/** Takes the numbers of the redeem kinds (handlers/redeem.ts); the router passes it in so the two files do not import each other. */
export type RedeemNumber = (ctx: Ctx, state: OpenState, value: number, resolved: Resolved) => Promise<Answer | null>;

export async function answerNumber(ctx: Ctx, value: number, redeemNumber?: RedeemNumber): Promise<Answer> {
  const { trx, channel, message, now } = ctx;
  // Resolved once for the whole message: the switch, the outside-the-list case and the chosen merchant all read it.
  const resolved = await resolve(ctx);
  if (resolved.kind === "off") return silent("switch_off");
  const state = await trx.selectFrom("whatsapp_chat_states").selectAll().where("channel_id", "=", channel.channelId).where("peer", "=", message.fromPhone).forUpdate().executeTakeFirst();
  if (!state) return say("no_list", noListReply(REPLY_OPTIONS));
  if (state.expires_at.getTime() <= now.getTime()) {
    await clearList(ctx);
    return say("list_expired", LIST_EXPIRED_REPLY);
  }
  const redeemed = await redeemNumber?.(ctx, state, value, resolved);
  if (redeemed) return redeemed;
  const options = Array.isArray(state.options) ? state.options.filter((o): o is string => typeof o === "string") : [];
  const chosen = options[value - 1];
  // A number outside the list leaves it open and shows it again.
  if (!chosen) {
    if (resolved.kind !== "members") return silent("switch_off");
    const members = options.map((id) => resolved.members.find((m) => m.merchantId === id)).filter((m): m is Member => m !== undefined);
    if (members.length === 0) {
      await clearList(ctx);
      return say("list_expired", LIST_EXPIRED_REPLY);
    }
    // Shown again as it was: it does not live longer for being asked twice.
    return say("pick_merchant", await listText(ctx, members));
  }
  await clearList(ctx);
  // The merchant is read now, not when the list was shown: the switch or the programme may have changed since.
  const member = resolved.kind === "members" ? resolved.members.find((m) => m.merchantId === chosen) : undefined;
  if (!member) return say("list_expired", LIST_EXPIRED_REPLY);
  return memberAnswer(ctx, member, state.kind === "pick_merchant_vouchers" ? "vouchers" : member.mode === "stamps" ? "stamps" : "points");
}

/**
 * A message that is no keyword. The shared number says so once a day to one sender (it is a notice, not
 * a conversation); a merchant's own number says nothing, because staff may be chatting there (PM CRM, Q3).
 * Nothing when every merchant this number belongs to has the switch off (D6).
 */
export async function answerOther(ctx: Ctx): Promise<Answer> {
  if (only(ctx.channel) !== null) return silent("not_keyword");
  const members = await membershipsOf(ctx);
  if (members.length > 0 && members.every((m) => !m.on)) return silent("switch_off");
  const enabled = members.filter((m) => m.on);
  const mode: ReplyMode = enabled.length > 0 && enabled.every((m) => m.mode === "stamps") ? "stamps" : "points";
  const link = await webChatLink(ctx.trx, enabled.map((m) => m.merchantId));
  const text = unknownWordReply(mode, REPLY_OPTIONS);
  // A guest who asks to order (PESAN, while the order agent is off at their merchants) is sent to the web chat, not told which words we know.
  const ordering = /^\s*pesan\b/i.test(ctx.message.text);
  return { outcome: "not_keyword", merchantId: null, reply: { key: "unknown_word", text: link ? (ordering ? webChatReply(link) : `${text}\n\n${webChatReply(link)}`) : text, once: "wa_unknown_word" } };
}

/** The one sentence that moves a guest's conversation from WhatsApp to the web chat. */
export const webChatReply = (link: WebChatLink) =>
  `Mau pesan atau lihat menu? Ngobrol dengan Kak Servi di web, ${link.branch ? "langsung ke cabangmu" : "lalu pilih cabangmu di sana"}: ${link.url}`;

/** A web chat link, and whether it is already one branch's (else the guest picks the branch on the page). */
export interface WebChatLink {
  url: string;
  branch: boolean;
}

/**
 * The page of Kak Servi's web chat for a guest known at these merchants, or null when it cannot be told
 * where to go: no branch has the web switch on, ORDER_BASE_URL is not set, or a random split is running (the control arm sees no chat). One branch in all gets its
 * own link; one merchant with several branches gets the merchant's link, where the guest picks a branch.
 */
export async function webChatLink(trx: Transaction<DB>, merchantIds: readonly string[], env: Record<string, string | undefined> = process.env): Promise<WebChatLink | null> {
  if (merchantIds.length === 0) return null;
  const rows = await trx
    .selectFrom("robot_store_settings as r")
    .innerJoin("stores as s", (join) => join.onRef("s.id", "=", "r.store_id").onRef("s.merchant_id", "=", "r.merchant_id"))
    .innerJoin("merchants as m", "m.id", "r.merchant_id")
    .select(["r.merchant_id", "m.slug", "s.code"])
    .where("r.merchant_id", "in", [...merchantIds])
    .where("r.web_enabled", "=", true)
    .where("s.is_active", "=", true)
    .where("s.deleted_at", "is", null)
    .where("m.deleted_at", "is", null)
    .orderBy("s.code")
    .execute();
  const slugs = new Set(rows.map((r) => r.slug));
  if (slugs.size !== 1) return null;
  // Under a random split (ROB-06a) a guest in the control arm never sees the chat, and the arm is settled in the browser; the link waits until the split ends.
  const settings = await getRobotSettings(trx, rows[0].merchant_id);
  if (splitActive(settings.offerLevel, settings.arms)) return null;
  const base = emailOrderUrl(rows[0].slug, env);
  if (!base) return null;
  return rows.length === 1 ? { url: `${base}?store=${encodeURIComponent(rows[0].code)}&chat=1`, branch: true } : { url: `${base}?chat=1`, branch: false };
}
