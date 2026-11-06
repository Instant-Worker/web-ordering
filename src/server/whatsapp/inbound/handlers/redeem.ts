import { randomInt } from "node:crypto";
import { guestLoyalty, type GuestReward } from "@/server/crm/guest";
import { senderNameForCustomer } from "@/server/crm/sender-names";
import { stampRewardOnSale } from "@/server/crm-bridge";
import { LIST_EXPIRED_REPLY, UNREGISTERED_REPLY, codeReply, codeStillValidReply, liveCodeWarningReply, confirmRedeemReply, noListReply, noRewardsReply, pointsChangedReply, rewardListReply, stampRedeemReply, tooFewPointsReply } from "../replies";
import {
  MAX_MERCHANTS,
  REPLY_OPTIONS,
  LIST_MINUTES,
  clearList,
  crm,
  listText,
  openList,
  resolve,
  say,
  silent,
  storeOf,
  type Answer,
  type Ctx,
  type Member,
  type OpenState,
  type Resolved,
} from "./guest";

/*
 * TUKAR and LANJUT over WhatsApp (ADR-091, #745 part d1; plan docs/plans/2026-11-03-745d-wa-tukar-kode.md).
 *
 * TUKAR lists the rewards the guest can pay for now (at most 5, 10 minutes, single use), a number picks
 * one, and LANJUT, from the same number only (the open question is keyed by channel and sender), makes a
 * redeem code. The code takes NO points: points leave when the cashier uses it (part d2), with the
 * balance read again then. One live code per guest per merchant: a new one cancels the old in the same
 * transaction. A stamp card has no code (D5). Nothing here issues a voucher or moves a balance, and the
 * code is written only to crm_wa_redeem_codes and the reply, never to an event or a log.
 */

const MAX_REWARDS = 5;
export const CODE_MINUTES = 15;
const CODE_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
const CODE_LENGTH = 8;
const REDEEM_KINDS = new Set(["pick_merchant_redeem", "pick_reward", "confirm_redeem", "redeem_warned", "consent_branch", "consent_branch_retry"]);

const minutesFrom = (now: Date, minutes: number) => new Date(now.getTime() + minutes * 60_000);

function newCode(): string {
  let code = "";
  for (let i = 0; i < CODE_LENGTH; i++) code += CODE_ALPHABET[randomInt(CODE_ALPHABET.length)];
  return code;
}

interface View {
  storeId: string;
  mode: "points" | "stamps";
  branch: string;
  points: number;
  rewards: GuestReward[];
}

/** The account as the guest reads it, read again each time: a cart is not a reservation, and neither is a list. */
async function viewOf(ctx: Ctx, member: Member): Promise<View | null> {
  const { trx, message, now } = ctx;
  const storeId = await storeOf(ctx, member);
  if (!storeId) return null;
  const loyalty = await guestLoyalty(crm(trx), { merchantId: member.merchantId, storeId, phone: message.fromPhone, now, rewardOnSale: stampRewardOnSale(trx, member.merchantId, storeId) });
  if (!loyalty.member) return null;
  const names = ctx.names ? await ctx.names(member.merchantId) : undefined;
  const branch = await senderNameForCustomer(crm(trx), member.merchantId, member.customerId, names);
  return { storeId, mode: loyalty.mode === "stamps" ? "stamps" : "points", branch, points: loyalty.member.points, rewards: loyalty.member.rewards };
}

const lines = (rewards: readonly GuestReward[]) => rewards.map((r) => ({ name: r.name, cost: r.pointsCost }));

async function setState(ctx: Ctx, kind: "pick_reward" | "confirm_redeem" | "redeem_warned", options: string[]): Promise<void> {
  const { trx, channel, message, now } = ctx;
  const expires = minutesFrom(now, LIST_MINUTES);
  const json = JSON.stringify(options);
  await trx
    .insertInto("whatsapp_chat_states")
    .values({ channel_id: channel.channelId, peer: message.fromPhone, kind, options: json, expires_at: expires, created_at: now })
    .onConflict((oc) => oc.columns(["channel_id", "peer"]).doUpdateSet({ kind, options: json, expires_at: expires, created_at: now }))
    .execute();
}

/** The reward list of one merchant, and the open question that goes with it unless `write` is false (a number outside the list shows it again as it was). */
async function rewardList(ctx: Ctx, member: Member, write: boolean): Promise<Answer> {
  const view = await viewOf(ctx, member);
  if (!view) return say("unregistered", UNREGISTERED_REPLY);
  if (view.mode === "stamps") {
    await clearList(ctx);
    return say("redeem", stampRedeemReply(view.branch), member.merchantId);
  }
  const affordable = view.rewards.filter((r) => r.affordable).sort((a, b) => a.pointsCost - b.pointsCost || a.name.localeCompare(b.name)).slice(0, MAX_REWARDS);
  if (affordable.length === 0) {
    await clearList(ctx);
    const cheapest = [...view.rewards].sort((a, b) => a.pointsCost - b.pointsCost)[0];
    return say("redeem", cheapest ? tooFewPointsReply({ name: cheapest.name, cost: cheapest.pointsCost }, view.points) : noRewardsReply(view.branch), member.merchantId);
  }
  if (write) await setState(ctx, "pick_reward", [member.merchantId, ...affordable.map((r) => r.programId)]);
  return say("redeem", rewardListReply(view.branch, view.points, lines(affordable)), member.merchantId);
}

/** TUKAR. */
export async function answerRedeem(ctx: Ctx): Promise<Answer> {
  const resolved = await resolve(ctx);
  if (resolved.kind === "off") return silent("switch_off");
  if (resolved.kind === "unregistered") return say("unregistered", UNREGISTERED_REPLY);
  const { members } = resolved;
  // A live code is shown first (Q-CRM-22, S20); a second TUKAR within the list's time opens the rewards.
  const state = await ctx.trx.selectFrom("whatsapp_chat_states").select(["kind", "expires_at"]).where("channel_id", "=", ctx.channel.channelId).where("peer", "=", ctx.message.fromPhone).forUpdate().executeTakeFirst();
  const warned = state?.kind === "redeem_warned" && state.expires_at.getTime() > ctx.now.getTime();
  if (!warned) {
    const live = await liveCode(ctx, members);
    if (live) {
      await setState(ctx, "redeem_warned", [live.merchantId]);
      return say("redeem", liveCodeWarningReply(live.code, live.expiresAt, ctx.now), live.merchantId);
    }
  }
  if (members.length === 1) return rewardList(ctx, members[0], true);
  const text = await openList(ctx, members.slice(0, MAX_MERCHANTS), "pick_merchant_redeem");
  return say("pick_merchant", text);
}

/** A number while one of the redeem questions is open; null for the other kinds, which answerNumber handles. */
export async function answerRewardNumber(ctx: Ctx, state: OpenState, value: number, resolved: Resolved): Promise<Answer | null> {
  if (!REDEEM_KINDS.has(state.kind)) return null;
  const options = Array.isArray(state.options) ? state.options.filter((o): o is string => typeof o === "string") : [];
  const members = resolved.kind === "members" ? resolved.members : [];
  if (state.kind === "pick_merchant_redeem") {
    const chosen = options[value - 1];
    if (!chosen) {
      const listed = options.map((id) => members.find((m) => m.merchantId === id)).filter((m): m is Member => m !== undefined);
      return listed.length === 0 ? say("list_expired", LIST_EXPIRED_REPLY) : say("pick_merchant", await listText(ctx, listed));
    }
    await clearList(ctx);
    const member = members.find((m) => m.merchantId === chosen);
    return member ? rewardList(ctx, member, true) : say("list_expired", LIST_EXPIRED_REPLY);
  }
  if (state.kind === "confirm_redeem" || state.kind === "redeem_warned" || state.kind.startsWith("consent_")) return say("no_list", noListReply(REPLY_OPTIONS));
  // pick_reward: [merchant, program, program, ...]
  const [merchantId, ...programIds] = options;
  const member = members.find((m) => m.merchantId === merchantId);
  if (!member) {
    await clearList(ctx);
    return say("list_expired", LIST_EXPIRED_REPLY);
  }
  const chosen = programIds[value - 1];
  if (!chosen) return rewardList(ctx, member, false);
  await clearList(ctx);
  const view = await viewOf(ctx, member);
  const reward = view?.mode === "points" ? view.rewards.find((r) => r.programId === chosen) : undefined;
  if (!view || !reward) return say("list_expired", LIST_EXPIRED_REPLY);
  // The balance is read now: it may have changed since the list was shown.
  if (!reward.affordable) return say("redeem_confirm", pointsChangedReply(view.points, reward.pointsCost), member.merchantId);
  await setState(ctx, "confirm_redeem", [member.merchantId, chosen]);
  return say("redeem_confirm", confirmRedeemReply({ name: reward.name, cost: reward.pointsCost }), member.merchantId);
}

/** The latest code still live for this number at any of its merchants, for a LANJUT whose first answer was lost. */
async function liveCode(ctx: Ctx, members: readonly Member[]): Promise<{ code: string; expiresAt: Date; merchantId: string } | null> {
  let best: { code: string; expiresAt: Date; merchantId: string; createdAt: Date } | null = null;
  for (const m of members) {
    const row = await ctx.trx
      .selectFrom("crm_wa_redeem_codes")
      .select(["code", "expires_at", "created_at"])
      .where("merchant_id", "=", m.merchantId)
      .where("customer_id", "=", m.customerId)
      .where("used_at", "is", null)
      .where("cancelled_at", "is", null)
      .where("expires_at", ">", ctx.now)
      .executeTakeFirst();
    if (row && (!best || row.created_at > best.createdAt)) best = { code: row.code, expiresAt: row.expires_at, merchantId: m.merchantId, createdAt: row.created_at };
  }
  return best;
}

/** Makes the code, in one transaction under the customer's row lock, with the reward and balance checked again and the old live code cancelled. */
async function createCode(ctx: Ctx, member: Member, programId: string): Promise<Answer> {
  const { trx, channel, now } = ctx;
  await trx.selectFrom("crm_customers").select("id").where("merchant_id", "=", member.merchantId).where("id", "=", member.customerId).forUpdate().executeTakeFirst();
  const view = await viewOf(ctx, member);
  const reward = view?.mode === "points" ? view.rewards.find((r) => r.programId === programId) : undefined;
  if (!view || !reward) return say("list_expired", LIST_EXPIRED_REPLY);
  if (!reward.affordable) return say("redeem_code", pointsChangedReply(view.points, reward.pointsCost), member.merchantId);
  await trx
    .updateTable("crm_wa_redeem_codes")
    .set({ cancelled_at: now })
    .where("merchant_id", "=", member.merchantId)
    .where("customer_id", "=", member.customerId)
    .where("used_at", "is", null)
    .where("cancelled_at", "is", null)
    .execute();
  const expiresAt = minutesFrom(now, CODE_MINUTES);
  for (let attempt = 0; attempt < 5; attempt++) {
    const code = newCode();
    const row = await trx
      .insertInto("crm_wa_redeem_codes")
      .values({ merchant_id: member.merchantId, customer_id: member.customerId, program_id: programId, store_id: view.storeId, channel_id: channel.channelId, code, points_cost: reward.pointsCost, expires_at: expiresAt, created_at: now })
      .onConflict((oc) => oc.columns(["merchant_id", "code"]).doNothing())
      .returning("id")
      .executeTakeFirst();
    if (row) return say("redeem_code", codeReply({ code, reward: reward.name, branch: view.branch, until: expiresAt, points: view.points, cost: reward.pointsCost }), member.merchantId);
  }
  throw new Error("Could not generate a unique redeem code.");
}

/** LANJUT: confirms the reward picked, once, from the number that picked it. */
export async function answerContinue(ctx: Ctx): Promise<Answer> {
  const { trx, channel, message, now } = ctx;
  const resolved = await resolve(ctx);
  if (resolved.kind === "off") return silent("switch_off");
  if (resolved.kind === "unregistered") return say("unregistered", UNREGISTERED_REPLY);
  const state = await trx.selectFrom("whatsapp_chat_states").selectAll().where("channel_id", "=", channel.channelId).where("peer", "=", message.fromPhone).forUpdate().executeTakeFirst();
  if (state?.kind === "confirm_redeem") {
    // Single use: the question is gone before the code is made, so a second LANJUT finds the code, not a second question.
    await clearList(ctx);
    if (state.expires_at.getTime() <= now.getTime()) return say("list_expired", LIST_EXPIRED_REPLY);
    const options = Array.isArray(state.options) ? state.options.filter((o): o is string => typeof o === "string") : [];
    const member = resolved.members.find((m) => m.merchantId === options[0]);
    if (!member || !options[1]) return say("list_expired", LIST_EXPIRED_REPLY);
    return createCode(ctx, member, options[1]);
  }
  if (!state || state.kind === "redeem_warned") {
    const live = await liveCode(ctx, resolved.members);
    if (live) return say("redeem_code", codeStillValidReply(live.code, live.expiresAt), live.merchantId);
  }
  return say("no_list", noListReply(REPLY_OPTIONS));
}
