import { sql, type Kysely } from "kysely";
import { normalizePhone } from "@/lib/contact";
import { loadSenderNames, stampRewardOnSale } from "@/server/crm-bridge";
import { maskName, maskPhone } from "@/server/crm/contact";
import type { CartLine } from "@/server/crm/contracts";
import { crmDb } from "@/server/crm/db";
import { CrmError } from "@/server/crm/errors";
import { createOtp, guestLoyalty, markPhoneVerified, memberIdForPhone, recordOtpSend, verifyOtp } from "@/server/crm/guest";
import { redeemMemberToken } from "@/server/crm/members";
import { readSavedProgram } from "@/server/crm/program";
import { ProviderError, type MessageSender } from "@/server/crm/sender";
import { senderNameFor } from "@/server/crm/sender-names";
import { holdVoucherForOrder, redeemReward, VOUCHER_HELD_MESSAGE } from "@/server/crm/vouchers";
import { recordWhatsAppOutcome, type WhatsAppGuard } from "@/server/crm/wa-sender-state";
import type { DB } from "@/server/db/types";
import { consumeRate } from "@/server/limits";
import { requirePermission, type CounterActor, type CounterDevice } from "./auth";
import type { CounterContext } from "./context";
import { CounterError, TEST_ORDER_UNCHANGEABLE, notFound } from "./errors";
import { recordMemberVoucherEvent } from "./member-events";
import { releaseIfNothingDue } from "./nothing-due";
import { assertChangeable, getOrder, lockOrder, recomputeTableSession, repriceOrder } from "./orders";

/*
 * The guest at the till (#403, ADR-077). Typing a number shows a masked name and level, so the order
 * collects points; nothing about the account. Seeing points and vouchers and using one needs proof the
 * guest owns the number: a WhatsApp code they read out, or the one-time QR from "Poin saya" (only a
 * verified member's phone shows one). A proof is for one order and lasts PROOF_MINUTES. The cashier
 * never receives the full number, the history or the ledger.
 *
 * Verification is a route, not a command: a command's refusal rolls back its transaction, which would
 * forget a wrong code's try (as with manager PINs, ADR-057). Using a voucher is a command, so a repeat
 * of the same command id answers the same and never holds twice.
 */

export const PROOF_MINUTES = 10;

const crm = (db: Kysely<DB>) => crmDb(db);

function phoneOf(raw: unknown): string {
  const phone = typeof raw === "string" && raw.length <= 20 ? normalizePhone(raw) : null;
  if (!phone) throw new CounterError("invalid_input", "Nomor HP belum benar, misalnya 0812 3456 7890.", { field: "phone" });
  return phone;
}

async function limit(db: Kysely<DB>, kind: Parameters<typeof consumeRate>[1], subject: string, now: Date, message: string) {
  if (!(await consumeRate(db, kind, subject, undefined, now))) throw new CounterError("rate_limited", message);
}

/** The points programme as guests see it: saved in Studio and on (ADR-035). */
async function liveProgram(db: Kysely<DB>, merchantId: string) {
  const program = await readSavedProgram(crm(db), merchantId);
  return program?.isActive ? program : null;
}

/** The member's number, the verified one first. The proof keeps only the customer id, so an erased guest leaves no number behind. */
async function memberPhone(db: Kysely<DB>, merchantId: string, customerId: string): Promise<string | null> {
  const identity = await crm(db)
    .selectFrom("crm_identities")
    .select("value")
    .where("merchant_id", "=", merchantId)
    .where("customer_id", "=", customerId)
    .where("kind", "=", "phone")
    .orderBy(sql`verified_at IS NULL`)
    .orderBy("created_at", "desc")
    .executeTakeFirst();
  return identity?.value ?? null;
}

async function activeMember(db: Kysely<DB>, merchantId: string, customerId: string) {
  return crm(db)
    .selectFrom("crm_customers as c")
    .leftJoin("crm_tiers as t", (join) => join.onRef("t.id", "=", "c.tier_id").onRef("t.merchant_id", "=", "c.merchant_id"))
    .select(["c.id", "c.full_name", "t.name as tier_name", "t.color as tier_color", "t.rank as tier_rank"])
    .where("c.merchant_id", "=", merchantId)
    .where("c.id", "=", customerId)
    .where("c.status", "=", "active")
    .executeTakeFirst();
}

// ---------------------------------------------------------------- Lookup

export type CustomerLookup =
  | { state: "off" }
  | { state: "new"; phone: string }
  | { state: "member"; phone: string; name: string; tier: { name: string; color: string } | null; mode: "points" | "stamps" };

/**
 * "No. HP pelanggan" (L1–L4): a masked name and level for a member, the same "new" answer for a number
 * with no member and for an erased guest. The points programme off answers "off" before any lookup.
 */
export async function lookupCustomer(db: Kysely<DB>, device: CounterDevice, actor: CounterActor, rawPhone: unknown, now: Date): Promise<CustomerLookup> {
  requirePermission(actor, "order.create");
  const phone = phoneOf(rawPhone);
  const program = await liveProgram(db, device.merchantId);
  if (!program) return { state: "off" };
  await limit(db, "counter_lookup_device", device.id, now, "Terlalu banyak pencarian dari perangkat ini. Coba lagi sebentar lagi.");
  const masked = maskPhone(phone);
  const customerId = await memberIdForPhone(crm(db), device.merchantId, phone);
  const member = customerId ? await activeMember(db, device.merchantId, customerId) : undefined;
  if (!member) return { state: "new", phone: masked };
  const stamps = program.mode === "stamps";
  return {
    state: "member",
    phone: masked,
    name: maskName(member.full_name),
    // No levels in stamp mode (#557).
    tier: member.tier_name && !stamps ? { name: member.tier_name, color: member.tier_color ?? "" } : null,
    mode: program.mode,
  };
}

// ---------------------------------------------------------------- Proof

async function orderAtStore(db: Kysely<DB>, device: CounterDevice, orderId: string) {
  const order = await db
    .selectFrom("orders")
    .select(["id", "is_test", "customer_phone"])
    .where("id", "=", orderId)
    .where("merchant_id", "=", device.merchantId)
    .where("store_id", "=", device.storeId)
    .executeTakeFirst();
  if (!order) throw notFound("Pesanan");
  // A test order is priced without member or voucher (ADR-058).
  if (order.is_test) throw new CounterError("invalid_state", TEST_ORDER_UNCHANGEABLE, { reason: "test_order" });
  return order;
}

/** "Kirim kode" (V1–V3): a WhatsApp code to the number, for the guest to read out. */
export async function sendMemberCode(
  db: Kysely<DB>,
  device: CounterDevice,
  actor: CounterActor,
  input: { orderId: string; phone: unknown },
  sender: MessageSender | null,
  guard: WhatsAppGuard | null,
  now: Date,
): Promise<{ state: "code_sent"; phone: string; expiresAt: Date }> {
  requirePermission(actor, "order.create");
  const phone = phoneOf(input.phone);
  await orderAtStore(db, device, input.orderId);
  if (!(await liveProgram(db, device.merchantId))) throw new CounterError("unavailable", "Program poin sedang tidak aktif.", { reason: "program_inactive" });
  if (!sender?.channels.includes("whatsapp")) {
    throw new CounterError("unavailable", "Kode WhatsApp belum aktif di toko ini. Pakai QR member dari HP tamu.", { reason: "verification_unavailable" });
  }
  // The number's limit is the one the guest's own page uses, so the till cannot add codes on top.
  await limit(db, "otp_send_phone", `${device.merchantId}:${phone}`, now, "Kode sudah dikirim beberapa kali ke nomor ini. Tunggu 15 menit lalu minta lagi.");
  await limit(db, "counter_otp_device", device.id, now, "Terlalu banyak kode dari perangkat ini. Coba lagi sebentar lagi.");
  const c = crm(db);
  const otp = await createOtp(c, { merchantId: device.merchantId, phone, now });
  try {
    const result = await sender.send({
      id: otp.id,
      channel: "whatsapp",
      to: phone,
      subject: null,
      body: "Kode verifikasi nomor HP",
      providerTemplateName: null,
      otp: { code: otp.code, senderName: senderNameFor(await loadSenderNames(db, device.merchantId), device.storeId) },
    });
    await recordOtpSend(c, device.merchantId, otp.id, { ok: true, providerMessageId: result.providerMessageId, log: result.log }, now);
    if (guard) await recordWhatsAppOutcome(c, guard, "sent", now);
  } catch (error) {
    const reason = error instanceof Error ? error.message : "send failed";
    // Closed, so this code can never be entered; the failure is kept on its row (no code in it).
    await recordOtpSend(c, device.merchantId, otp.id, { ok: false, error: reason, log: error instanceof ProviderError ? error.log : undefined }, now);
    if (guard) await recordWhatsAppOutcome(c, guard, "failed", now);
    throw new CounterError("unavailable", "Kode belum terkirim ke WhatsApp. Coba lagi sebentar lagi, atau pakai QR member.", { reason: "send_failed" });
  }
  return { state: "code_sent", phone: maskPhone(phone), expiresAt: otp.expiresAt };
}

const CODE_REFUSED: Record<"no_code" | "expired" | "too_many", string> = {
  no_code: "Belum ada kode untuk nomor ini. Tekan Kirim kode dulu.",
  expired: "Kodenya sudah tidak berlaku. Kirim kode baru.",
  too_many: "Terlalu banyak kode salah. Kirim kode baru.",
};

/**
 * The guest's proof (V4–V9): the code they read out, or their member QR. A right code also marks the
 * number verified, as the guest's own page does. A proof is written only for an active member; a
 * number with no member is verified and collects points, with nothing to use.
 */
export async function verifyMember(
  db: Kysely<DB>,
  device: CounterDevice,
  actor: CounterActor,
  input: { orderId: string; phone?: unknown; code?: unknown; memberToken?: unknown },
  now: Date,
): Promise<MemberView> {
  requirePermission(actor, "order.create");
  const order = await orderAtStore(db, device, input.orderId);
  if (!(await liveProgram(db, device.merchantId))) throw new CounterError("unavailable", "Program poin sedang tidak aktif.", { reason: "program_inactive" });
  await limit(db, "counter_verify_device", device.id, now, "Terlalu banyak percobaan dari perangkat ini. Coba lagi sebentar lagi.");
  const c = crm(db);
  let phone: string;
  let customerId: string | null;
  let method: "code" | "member_qr";
  if (typeof input.memberToken === "string" && input.memberToken) {
    method = "member_qr";
    customerId = await redeemMemberToken(c, device.merchantId, input.memberToken.trim(), device.id, now);
    if (!customerId) {
      throw new CounterError("unprocessable", "QR member sudah dipakai atau kedaluwarsa. Minta tamu membuka ulang Poin saya.", { reason: "qr_invalid" });
    }
    const found = await memberPhone(db, device.merchantId, customerId);
    if (!found) throw new CounterError("unprocessable", "QR member ini belum punya nomor HP. Pakai kode WhatsApp.", { reason: "qr_invalid" });
    phone = found;
  } else {
    method = "code";
    phone = phoneOf(input.phone);
    const code = typeof input.code === "string" ? input.code.trim() : "";
    if (!/^\d{6}$/.test(code)) throw new CounterError("invalid_input", "Kode terdiri dari 6 angka.", { field: "code" });
    // verifyOtp commits the try in its own transaction, so a refusal below still counts it.
    const check = await verifyOtp(c, { merchantId: device.merchantId, phone, code, now });
    if (!check.ok) {
      if (check.reason === "wrong") throw new CounterError("unprocessable", "Kodenya belum cocok.", { reason: "code_wrong", attemptsLeft: check.attemptsLeft });
      throw new CounterError("unprocessable", CODE_REFUSED[check.reason], { reason: `code_${check.reason}` });
    }
    await markPhoneVerified(c, device.merchantId, phone, now, stampRewardOnSale(db, device.merchantId, device.storeId));
    customerId = await memberIdForPhone(c, device.merchantId, phone);
  }
  const member = customerId ? await activeMember(db, device.merchantId, customerId) : undefined;
  // A member voucher on the order belongs to the number that used it: another guest's proof would move
  // the order's points away from the voucher's owner. Remove the voucher first.
  if (order.customer_phone !== phone && (await memberDiscount(db, order.id))) {
    throw new CounterError("invalid_state", "Pesanan ini sudah memakai voucher pelanggan lain. Hapus voucher itu dulu.", { reason: "one_voucher" });
  }
  await db.transaction().execute(async (trx) => {
    // The order collects the points of the number the guest proved, as the receipt field does (#402).
    if (order.customer_phone !== phone) await trx.updateTable("orders").set({ customer_phone: phone }).where("id", "=", order.id).execute();
    if (!member) return;
    await trx
      .insertInto("counter_member_proofs")
      .values({
        merchant_id: device.merchantId,
        store_id: device.storeId,
        order_id: order.id,
        customer_id: member.id,
        method,
        device_id: device.id,
        membership_id: actor.membershipId,
        created_at: now,
        expires_at: new Date(now.getTime() + PROOF_MINUTES * 60_000),
      })
      .execute();
  });
  // Verified, but no member to show (V8): the order collects points; nothing to use, so no proof.
  if (!member) return { verified: true, phone: maskPhone(phone), member: null };
  return memberView(db, device, actor, order.id, now);
}

// ---------------------------------------------------------------- What the cashier sees

export type MemberView =
  | { verified: false }
  | { verified: true; phone: string; member: null }
  | {
      verified: true;
      phone: string;
      expiresAt: Date;
      member: {
        name: string;
        mode: "points" | "stamps";
        points: number;
        tier: { name: string; color: string } | null;
        stampCard: { filled: number; perCard: number } | null;
        vouchers: { code: string; name: string; discountType: string; value: number; maxDiscount: number | null; minSpend: number; expiresAt: Date }[];
        rewards: { programId: string; name: string; pointsCost: number; affordable: boolean }[];
      };
      /**
       * The member voucher on this order, when there is one: only one per order (ADR-035). `removable`
       * when it was used at the till; a guest's own voucher from Servana Order stays (ADR-077).
       */
      applied: { discountId: string; name: string; amount: number; removable: boolean } | null;
    };

async function liveProof(db: Kysely<DB>, device: CounterDevice, orderId: string, now: Date) {
  return db
    .selectFrom("counter_member_proofs")
    .select(["customer_id", "expires_at"])
    .where("merchant_id", "=", device.merchantId)
    .where("store_id", "=", device.storeId)
    .where("order_id", "=", orderId)
    .where("expires_at", ">", now)
    .orderBy("created_at", "desc")
    .executeTakeFirst();
}

async function memberDiscount(db: Kysely<DB>, orderId: string) {
  return db
    .selectFrom("order_discounts")
    .select(["id", "name", "amount", "applied_by"])
    .where("order_id", "=", orderId)
    .where("crm_voucher_redemption_id", "is not", null)
    .executeTakeFirst();
}

/**
 * The member's points, vouchers usable at this store and rewards, behind a live proof for this order.
 * Masked name and number only: no history, no ledger, no full number (#403).
 */
export async function memberView(db: Kysely<DB>, device: CounterDevice, actor: CounterActor, orderId: string, now: Date): Promise<MemberView> {
  requirePermission(actor, "order.create");
  await orderAtStore(db, device, orderId);
  const proof = await liveProof(db, device, orderId, now);
  if (!proof) return { verified: false };
  const member = await activeMember(db, device.merchantId, proof.customer_id);
  const phone = member ? await memberPhone(db, device.merchantId, member.id) : null;
  // Erased since the proof (R7): nothing to show, and no number left to show.
  if (!member || !phone) return { verified: false };
  const loyalty = await guestLoyalty(crm(db), {
    merchantId: device.merchantId,
    storeId: device.storeId,
    phone,
    now,
    rewardOnSale: stampRewardOnSale(db, device.merchantId, device.storeId),
  });
  const applied = await memberDiscount(db, orderId);
  const m = loyalty.member;
  return {
    verified: true,
    phone: maskPhone(phone),
    expiresAt: proof.expires_at,
    member: {
      name: maskName(member.full_name),
      mode: loyalty.mode,
      points: m?.points ?? 0,
      tier: m?.tier ? { name: m.tier.name, color: m.tier.color } : null,
      stampCard: m?.stampCard ? { filled: m.stampCard.filled, perCard: m.stampCard.perCard } : null,
      vouchers: (m?.vouchers ?? []).map((v) => ({ code: v.code, name: v.name, discountType: v.discountType, value: v.value, maxDiscount: v.maxDiscount, minSpend: v.minSpend, expiresAt: v.expiresAt })),
      rewards: (m?.rewards ?? []).map((r) => ({ programId: r.programId, name: r.name, pointsCost: r.pointsCost, affordable: r.affordable })),
    },
    applied: applied ? { discountId: applied.id, name: applied.name, amount: Number(applied.amount), removable: applied.applied_by !== null } : null,
  };
}

// ---------------------------------------------------------------- Using a voucher

/** The order's lines as CRM's voucher check reads them, with what the dish promos left (ADR-044). */
async function orderCart(ctx: CounterContext, orderId: string): Promise<{ lines: CartLine[]; dishPrice: (dishId: string) => number | null }> {
  const items = await ctx.db
    .selectFrom("order_items")
    .select(["id", "parent_order_item_id", "dish_id", "customization_option_id", "depth", "qty", "unit_price", "line_total"])
    .where("order_id", "=", orderId)
    .where("voided_at", "is", null)
    .execute();
  const promos = await ctx.db.selectFrom("order_discounts").select(["order_item_id", "amount"]).where("order_id", "=", orderId).where("order_item_id", "is not", null).execute();
  const lineDiscount = new Map<string, number>();
  for (const p of promos) lineDiscount.set(p.order_item_id!, (lineDiscount.get(p.order_item_id!) ?? 0) + Number(p.amount));
  const topOf = new Map<string, string>();
  for (const item of [...items].sort((a, b) => a.depth - b.depth)) topOf.set(item.id, item.parent_order_item_id ? (topOf.get(item.parent_order_item_id) ?? item.parent_order_item_id) : item.id);
  const tops = items.filter((item) => item.depth === 0 && item.dish_id);
  const lines = tops.map((top) => {
    const under = items.filter((item) => item.depth > 0 && topOf.get(item.id) === top.id);
    return {
      dishId: top.dish_id!,
      qty: top.qty,
      lineTotal: Number(top.line_total) + under.reduce((sum, item) => sum + Number(item.line_total), 0),
      optionIds: under.map((item) => item.customization_option_id).filter((id): id is string => Boolean(id)),
    };
  });
  const dishPrice = (dishId: string) => {
    const top = tops.find((item) => item.dish_id === dishId);
    if (!top) return null;
    const unit = Number(top.unit_price);
    return Math.max(0, Math.min(unit, unit * top.qty - (lineDiscount.get(top.id) ?? 0)));
  };
  return { lines, dishPrice };
}

/** The order locked and changeable, its live proof and its member, and no member voucher yet (R2, R4, R5, R7). */
async function redeemable(ctx: CounterContext, orderId: string) {
  requirePermission(ctx.actor, "order.create");
  const order = await lockOrder(ctx, orderId);
  await assertChangeable(ctx, order, "discount");
  const proof = await liveProof(ctx.db, ctx.device, order.id, ctx.now);
  if (!proof) {
    throw new CounterError("forbidden", "Verifikasi pelanggan dulu (kode WhatsApp atau QR member).", { reason: "verification_required" });
  }
  const member = await activeMember(ctx.db, ctx.device.merchantId, proof.customer_id);
  if (!member) throw new CounterError("not_found", "Pelanggan tidak ditemukan.", { reason: "member_gone" });
  if (!(await liveProgram(ctx.db, ctx.device.merchantId))) throw new CounterError("unavailable", "Program poin sedang tidak aktif.", { reason: "program_inactive" });
  return { order, proof, member };
}

async function refuseSecondVoucher(ctx: CounterContext, orderId: string) {
  if (await memberDiscount(ctx.db, orderId)) {
    throw new CounterError("invalid_state", "Pesanan ini sudah memakai voucher pelanggan. Hapus dulu untuk ganti voucher.", { reason: "one_voucher" });
  }
  // One bill-level discount: a member's voucher or a bill promo, never both (ADR-035). A guest's QR
  // order paid at the counter can carry a bill promo from Servana Order; it stays, and the voucher waits.
  const billPromo = await ctx.db
    .selectFrom("order_discounts")
    .select("id")
    .where("order_id", "=", orderId)
    .where("promotion_id", "is not", null)
    .where("order_item_id", "is", null)
    .executeTakeFirst();
  if (billPromo) {
    throw new CounterError("invalid_state", "Pesanan ini sudah memakai promo. Voucher pelanggan tidak bisa digabung dengan promo.", { reason: "bill_promo" });
  }
}

/** Holds the voucher for the order and puts its discount on the bill. Committed when the order is paid. */
async function holdOnOrder(
  ctx: CounterContext,
  order: Awaited<ReturnType<typeof lockOrder>>,
  customer: { id: string; tier_rank: number | null },
  code: string,
) {
  const { lines, dishPrice } = await orderCart(ctx, order.id);
  const subtotal = Number(order.subtotal);
  let hold;
  try {
    hold = await holdVoucherForOrder(crm(ctx.db), {
      merchantId: ctx.device.merchantId,
      code,
      customerId: customer.id,
      customerTierRank: customer.tier_rank ?? 0,
      storeId: ctx.device.storeId,
      channel: order.channel,
      subtotal,
      // What the other discounts on the bill left, so the bill never goes below zero.
      discountBase: Math.max(0, subtotal - Number(order.discount_total)),
      lines,
      dishPrice,
      now: ctx.now,
      orderId: order.id,
      // No timer of its own: committed when the counter is paid, released when the order is cancelled (ADR-062).
      holdUntil: null,
    });
  } catch (error) {
    // Another order took the same personal voucher at the same moment (crm_voucher_redemptions_voucher_uq).
    if ((error as { code?: string }).code === "23505") throw new CounterError("unprocessable", VOUCHER_HELD_MESSAGE, { reason: "held" });
    throw error;
  }
  if (!hold.ok) throw new CounterError("unprocessable", hold.reason, { reason: hold.code });
  const discount = await ctx.db
    .insertInto("order_discounts")
    .values({
      order_id: order.id,
      name: hold.name,
      code: code.trim().toUpperCase(),
      amount: hold.discount,
      reason: "Voucher pelanggan",
      crm_voucher_redemption_id: hold.redemptionId!,
      // The cashier who used it: Counter's member vouchers are told apart from a guest's own (anomaly A1).
      applied_by: ctx.actor.membershipId,
    })
    .returning("id")
    .executeTakeFirstOrThrow();
  // Every use is kept, also after a removal: the shift anomaly counts uses, not the vouchers left on
  // orders, so use, remove, use is two (PM condition (b) on #607).
  const phone = await memberPhone(ctx.db, ctx.device.merchantId, customer.id);
  await recordMemberVoucherEvent(ctx, {
    action: "applied",
    orderId: order.id,
    orderShiftId: order.shift_id,
    customerId: customer.id,
    phoneMasked: phone ? maskPhone(phone) : "****",
    discountId: discount.id,
    redemptionId: hold.redemptionId!,
    voucherName: hold.name,
    amount: hold.discount,
  });
  await repriceOrder(ctx.db, order.id);
  if (order.table_session_id) await recomputeTableSession(ctx.db, order.table_session_id);
  // A voucher that covers the whole bill leaves nothing to pay: a held guest order goes to the kitchen (#442).
  await releaseIfNothingDue(ctx, order.id);
}

/** "Pakai" on one of the member's vouchers (R1–R7). */
export async function applyMemberVoucher(ctx: CounterContext, input: { orderId: string; code: string }) {
  const { order, member } = await redeemable(ctx, input.orderId);
  await refuseSecondVoucher(ctx, order.id);
  await holdOnOrder(ctx, order, member, input.code);
  return getOrder(ctx.db, ctx.device.storeId, order.id, ctx.now);
}

/**
 * "Tukar" on a reward (R8–R9): the points buy the voucher and it goes on the order in one transaction,
 * so a voucher the order cannot use spends nothing. The key makes a repeat buy nothing twice.
 */
export async function redeemMemberReward(ctx: CounterContext, input: { orderId: string; programId: string; idempotencyKey: string }) {
  const { order, member } = await redeemable(ctx, input.orderId);
  await refuseSecondVoucher(ctx, order.id);
  let bought;
  try {
    bought = await redeemReward(crm(ctx.db), {
      merchantId: ctx.device.merchantId,
      customerId: member.id,
      programId: input.programId,
      storeId: ctx.device.storeId,
      idempotencyKey: input.idempotencyKey,
      now: ctx.now,
    });
  } catch (error) {
    if (error instanceof CrmError) throw new CounterError("unprocessable", error.message, { reason: error.code });
    throw error;
  }
  await holdOnOrder(ctx, order, member, bought.code);
  return { ...(await getOrder(ctx.db, ctx.device.storeId, order.id, ctx.now)), pointsSpent: bought.pointsSpent };
}
