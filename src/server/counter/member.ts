import { sql, type Kysely } from "kysely";
import { normalizeMobilePhone } from "@/lib/contact";
import { stampRewardOnSale } from "@/server/crm-bridge";
import { tillHoldUntil } from "@/server/crm-bridge/holds";
import { maskName, maskPhone } from "@/server/crm/contact";
import type { CartLine } from "@/server/crm/contracts";
import { crmDb } from "@/server/crm/db";
import { CrmError } from "@/server/crm/errors";
import { createOtp, guestLoyalty, markPhoneVerified, memberIdForPhone, recordOtpSend, verifyOtp } from "@/server/crm/guest";
import { redeemMemberToken } from "@/server/crm/members";
import { readSavedProgram } from "@/server/crm/program";
import { ProviderError, type MessageSender } from "@/server/crm/sender";
import { checkVoucher, computeDiscount, getVoucherProgram, holdVoucherForOrder, redeemReward, VOUCHER_HELD_MESSAGE } from "@/server/crm/vouchers";
import { recordWhatsAppOutcome, type WhatsAppGuard } from "@/server/crm/wa-sender-state";
import type { DB, Json } from "@/server/db/types";
import { consumeRate } from "@/server/limits";
import { lockKey, requirePermission, type CounterActor, type CounterDevice } from "./auth";
import type { CounterContext } from "./context";
import { CounterError, TEST_ORDER_UNCHANGEABLE, notFound } from "./errors";
import { PROVEN_ORIGINS, recordCustomerNumberEvent, recordMemberVoucherEvent } from "./member-events";
import { releaseIfNothingDue } from "./nothing-due";
import { assertChangeable, changeBlock, getOrder, lockOrder, recomputeTableSession, repriceOrder } from "./orders";
import { getTableSession } from "./tables";
import { chooseSender } from "@/server/whatsapp/choose-sender";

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
/** Counter's WhatsApp code lasts as long as its message says, in the PM's words on #607. */
export const COUNTER_CODE_MINUTES = 10;

type LoyaltyMode = "points" | "stamps";
const unitOf = (mode: LoyaltyMode | undefined) => (mode === "stamps" ? "stempel" : "poin");

const crm = (db: Kysely<DB>) => crmDb(db);

function phoneOf(raw: unknown): string {
  const phone = typeof raw === "string" && raw.length <= 20 ? normalizeMobilePhone(raw) : null;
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

/** The live programme, or the refusal in its own unit (stempel for a stamp card, QA M2 on #607). */
async function requireLiveProgram(db: Kysely<DB>, merchantId: string) {
  const program = await readSavedProgram(crm(db), merchantId);
  if (!program?.isActive) {
    throw new CounterError("unavailable", `Program ${unitOf(program?.mode)} sedang tidak aktif.`, { reason: "program_inactive" });
  }
  return program;
}

/**
 * What Counter's code names (B2 on #607): the brand of this store (its own brand, else the merchant's
 * main brand, else the merchant's name; never "Servana") and the store's name, both from settings.
 */
async function counterCodeNames(db: Kysely<DB>, merchantId: string, storeId: string): Promise<{ brand: string; store: string }> {
  const row = await db
    .selectFrom("stores as s")
    .innerJoin("merchants as m", "m.id", "s.merchant_id")
    .leftJoin("brands as b", (join) => join.onRef("b.id", "=", "s.brand_id").onRef("b.merchant_id", "=", "s.merchant_id"))
    .leftJoin("merchant_brand as mb", "mb.merchant_id", "m.id")
    .select(["s.name as store_name", "b.brand_name as store_brand", "mb.brand_name as main_brand", "m.name as merchant_name"])
    .where("s.id", "=", storeId)
    .where("s.merchant_id", "=", merchantId)
    .executeTakeFirstOrThrow();
  return { brand: row.store_brand?.trim() || row.main_brand?.trim() || row.merchant_name, store: row.store_name };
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
    .select(["id", "is_test", "customer_phone", "customer_phone_origin", "shift_id", "channel", "subtotal", "discount_total", "status", "table_session_id"])
    .where("id", "=", orderId)
    .where("merchant_id", "=", device.merchantId)
    .where("store_id", "=", device.storeId)
    .executeTakeFirst();
  if (!order) throw notFound("Pesanan");
  // A test order is priced without member or voucher (ADR-058).
  if (order.is_test) throw new CounterError("invalid_state", TEST_ORDER_UNCHANGEABLE, { reason: "test_order" });
  return order;
}

/** What the panel works on: one order, or a whole table bill (#611, ADR-081). */
export type MemberTarget = { orderId: string } | { tableSessionId: string };

/** Why an order on a table bill is not proved or given a voucher on its own: one per payment (#611). */
export const ON_BILL_REFUSAL = "Pesanan ini masuk bill meja. Pakai Pelanggan di layar bayar bill meja.";

function refuseOnBill(order: { table_session_id: string | null }) {
  if (order.table_session_id) throw new CounterError("invalid_state", ON_BILL_REFUSAL, { reason: "on_bill" });
}

/**
 * A table bill at this store and its live orders, oldest first. `forChange`: still open for a number,
 * a proof or a voucher; a closed or paid bill can only be read.
 */
async function billAtStore(db: Kysely<DB>, device: CounterDevice, sessionId: string, forChange: boolean) {
  const bill = await db
    .selectFrom("table_sessions")
    .select(["id", "status", "customer_phone", "customer_phone_origin"])
    .where("id", "=", sessionId)
    .where("store_id", "=", device.storeId)
    .executeTakeFirst();
  if (!bill) throw notFound("Bill meja");
  if (forChange && bill.status !== "open" && bill.status !== "bill_requested") {
    throw new CounterError("invalid_state", "Bill meja ini sudah ditutup.", { status: bill.status });
  }
  const orders = await db
    .selectFrom("orders")
    .select(["id", "is_test", "customer_phone", "customer_phone_origin", "shift_id", "channel", "subtotal", "discount_total", "grand_total", "status", "table_session_id"])
    .where("table_session_id", "=", bill.id)
    .where("merchant_id", "=", device.merchantId)
    .where("store_id", "=", device.storeId)
    .where("status", "not in", ["cancelled", "expired"])
    .orderBy("placed_at")
    .orderBy("id")
    .execute();
  // A bill holding a test order takes no money, so no member or voucher either (ADR-058).
  if (orders.some((o) => o.is_test)) throw new CounterError("invalid_state", TEST_ORDER_UNCHANGEABLE, { reason: "test_order" });
  return { ...bill, orders };
}

type Bill = Awaited<ReturnType<typeof billAtStore>>;

/** The bill's orders that collect on the bill's number: no number of their own, or the bill's (PM rule 2 on #611). */
const onBillNumber = (bill: Pick<Bill, "orders" | "customer_phone">) => bill.orders.filter((o) => !o.customer_phone || o.customer_phone === bill.customer_phone);

/** What the bill's number earns on, for the cashier's sentence (PM rule 8 on #611). */
function billNote(bill: Bill, program: { mode: LoyaltyMode; stampMinSpend: number } | null): BillNote {
  const takers = onBillNumber(bill);
  return {
    amount: takers.reduce((sum, o) => sum + Number(o.grand_total), 0),
    ownNumber: bill.orders.length - takers.length,
    // A stamp card gives one stamp only from the minimum (ADR-075), so the panel never promises one below it (QA #655).
    ...(program?.mode === "stamps" ? { stampMinSpend: program.stampMinSpend } : {}),
  };
}

/** Where a change of the bill's number is written for the shift's anomaly: its first order taking the number. */
const billEventOrder = (bill: Bill) => bill.orders.find((o) => !o.customer_phone) ?? onBillNumber(bill)[0] ?? null;

/**
 * The bill as a voucher sees it (PM rule 4 on #611): every line and the whole subtotal, for the minimum
 * spend and the discount; the discount itself goes on the order with the most left to take among those on
 * the bill's number, and no more than that order has left.
 */
function billFit(bill: Bill): FitOrder {
  const left = (o: Bill["orders"][number]) => Math.max(0, Number(o.subtotal) - Number(o.discount_total));
  const carrier = onBillNumber(bill).reduce<Bill["orders"][number] | null>((best, o) => (!best || left(o) > left(best) ? o : best), null);
  return {
    id: carrier?.id ?? null,
    channel: carrier?.channel ?? bill.orders[0]?.channel ?? "dine_in",
    subtotal: bill.orders.reduce((sum, o) => sum + Number(o.subtotal), 0),
    discount_total: bill.orders.reduce((sum, o) => sum + Number(o.discount_total), 0),
    orderIds: bill.orders.map((o) => o.id),
    cap: carrier ? left(carrier) : 0,
    empty: bill.orders.length === 0,
    bill: true,
  };
}

/** The target's number and the orders it covers. */
async function targetAtStore(db: Kysely<DB>, device: CounterDevice, target: MemberTarget, forChange: boolean) {
  if ("tableSessionId" in target) {
    const bill = await billAtStore(db, device, target.tableSessionId, forChange);
    // `orderIds`: the orders whose number the bill's is, for the voucher that owns a number.
    return { bill, order: null, phone: bill.customer_phone, origin: bill.customer_phone_origin, orderIds: onBillNumber(bill).map((o) => o.id) };
  }
  const order = await orderAtStore(db, device, target.orderId);
  if (forChange) refuseOnBill(order);
  return { bill: null, order, phone: order.customer_phone, origin: order.customer_phone_origin, orderIds: [order.id] };
}

/** "Kirim kode" (V1–V3): a WhatsApp code to the number, for the guest to read out. */
export async function sendMemberCode(
  db: Kysely<DB>,
  device: CounterDevice,
  actor: CounterActor,
  input: { target: MemberTarget; phone: unknown },
  sender: MessageSender | null,
  guard: WhatsAppGuard | null,
  now: Date,
  env: Record<string, string | undefined> = process.env,
): Promise<{ state: "code_sent"; phone: string; expiresAt: Date }> {
  requirePermission(actor, "order.create");
  const phone = phoneOf(input.phone);
  await targetAtStore(db, device, input.target, true);
  const program = await requireLiveProgram(db, device.merchantId);
  if (!sender?.channels.includes("whatsapp")) {
    throw new CounterError("unavailable", "Kode WhatsApp belum aktif di toko ini. Pakai QR member dari HP tamu.", { reason: "verification_unavailable" });
  }
  await limit(db, "counter_otp_device", device.id, now, "Terlalu banyak kode dari perangkat ini. Coba lagi sebentar lagi.");
  const c = crm(db);
  // Only a member has anything to show (M7, PM on #607): a number with no member, or an erased guest's,
  // is a new guest that starts from zero. No code is sent, and the order still collects on the number.
  const customerId = await memberIdForPhone(c, device.merchantId, phone);
  if (!customerId || !(await activeMember(db, device.merchantId, customerId))) {
    const unit = unitOf(program.mode);
    throw new CounterError("unprocessable", `Nomor ini belum punya ${unit}, jadi kode tidak dikirim. ${unit === "poin" ? "Poin" : "Stempel"} pesanan ini tetap masuk ke nomor ini.`, {
      reason: "no_member",
    });
  }
  // The number's limit is the one the guest's own page uses, so the till cannot add codes on top.
  await limit(db, "otp_send_phone", `${device.merchantId}:${phone}`, now, "Kode sudah dikirim beberapa kali ke nomor ini. Tunggu 15 menit lalu minta lagi.");
  const otp = await createOtp(c, { merchantId: device.merchantId, phone, now, ttlSeconds: COUNTER_CODE_MINUTES * 60 });
  const chosen = await chooseSender(db, { merchantId: device.merchantId, purpose: "transactional", kind: "counter_code", now }, { shared: { sender, guard }, env });
  if (!chosen.ok) throw new CounterError("unavailable", "Kode WhatsApp belum aktif di toko ini. Pakai QR member dari HP tamu.", { reason: "verification_unavailable" });
  try {
    const result = await chosen.sender.send({
      id: otp.id,
      channel: "whatsapp",
      to: phone,
      subject: null,
      body: "Kode verifikasi nomor HP",
      providerTemplateName: null,
      otp: { code: otp.code, counter: { ...(await counterCodeNames(db, device.merchantId, device.storeId)), unit: unitOf(program.mode), minutes: COUNTER_CODE_MINUTES } },
    });
    await recordOtpSend(c, device.merchantId, otp.id, { ok: true, providerMessageId: result.providerMessageId, log: result.log }, now);
    if (chosen.guard) await recordWhatsAppOutcome(c, chosen.guard, "sent", now);
  } catch (error) {
    const reason = error instanceof Error ? error.message : "send failed";
    // Closed, so this code can never be entered; the failure is kept on its row (no code in it).
    await recordOtpSend(c, device.merchantId, otp.id, { ok: false, error: reason, log: error instanceof ProviderError ? error.log : undefined }, now);
    if (chosen.guard) await recordWhatsAppOutcome(c, chosen.guard, "failed", now);
    throw new CounterError("unavailable", "Kode belum terkirim ke WhatsApp. Coba lagi sebentar lagi, atau pakai QR member.", { reason: "send_failed" });
  }
  return { state: "code_sent", phone: maskPhone(phone), expiresAt: otp.expiresAt };
}


/**
 * Why another number cannot go on an order that carries a member voucher (QA m1 on #610), said as what
 * the cashier can do: remove a voucher used at the till first, or nothing when it is the guest's own
 * voucher from Servana Order or already used by a payment, which the till cannot remove.
 */
async function voucherOwnsNumber(db: Kysely<DB>, device: CounterDevice, orderIds: string[], now: Date): Promise<CounterError | null> {
  const applied = await memberDiscount(db, orderIds);
  if (!applied) return null;
  const removable = await discountRemovable(db, device, applied, now);
  if (removable) return new CounterError("invalid_state", "Pesanan ini sudah memakai voucher pelanggan lain. Hapus voucher itu dulu.", { reason: "one_voucher", removable: true });
  const guests = applied.applied_by === null;
  return new CounterError(
    "invalid_state",
    guests ? "Pesanan ini memakai voucher tamu, jadi nomornya tidak bisa diganti." : "Voucher pelanggan di pesanan ini sudah terpakai, jadi nomornya tidak bisa diganti.",
    { reason: "one_voucher", removable: false },
  );
}

/**
 * The number the cashier looked up, kept on the order with no proof (#608, ADR-077). The panel says
 * "Poin pesanan ini masuk ke nomor ini" after "Cari", so the order must carry the number for earning
 * points or stamps and for the receipt, as the cart's "No. HP pelanggan" field does. It proves
 * nothing: seeing points and using a voucher still need a code or the member QR.
 *
 * Replacing a number already on the order (QA M1 on #610, ADR-077):
 * - one the guest proved (logged in with a code on Servana Order, or proved at the till) is refused,
 *   `proven_number`: only a proof of the new number replaces it;
 * - a member voucher on the order keeps its owner's number (`one_voucher`, said as the till can act);
 * - an unproven one needs `replace: true`, which the panel sends only after the cashier confirms
 *   "Ganti nomor di pesanan ini?", so an older client cannot replace one silently (`replace_confirm`).
 * Every change is an event, and a replacement an audit row too, shown on the shift page. A proof given
 * for the earlier number ends. Scoped to the device's merchant and store; the command id makes a
 * repeat change nothing.
 */
export async function attachOrderNumber(
  ctx: CounterContext,
  input: { orderId: string; phone: string; replace?: boolean },
): Promise<{ orderId: string; phone: string }> {
  requirePermission(ctx.actor, "order.create");
  const order = await lockOrder(ctx, input.orderId);
  // A test order is priced and kept without a member (ADR-058).
  if (order.is_test) throw new CounterError("invalid_state", TEST_ORDER_UNCHANGEABLE, { reason: "test_order" });
  // A completed order has earned already: moving its number would move points or stamps after the fact.
  if (order.status === "completed" || order.status === "cancelled" || order.status === "refunded" || order.status === "expired") {
    throw new CounterError("invalid_state", "Pesanan ini sudah selesai atau dibatalkan.", { status: order.status });
  }
  const phone = phoneOf(input.phone);
  if (order.customer_phone === phone) return { orderId: order.id, phone: maskPhone(phone) };
  const voucher = await voucherOwnsNumber(ctx.db, ctx.device, [order.id], ctx.now);
  if (voucher) throw voucher;
  const previous = order.customer_phone ? maskPhone(order.customer_phone) : null;
  if (order.customer_phone && order.customer_phone_origin && PROVEN_ORIGINS.has(order.customer_phone_origin)) {
    throw new CounterError(
      "invalid_state",
      "Nomor di pesanan ini sudah dibuktikan tamu. Untuk menggantinya, pemilik nomor baru perlu membuktikan nomornya dengan kode WA atau QR member.",
      { reason: "proven_number", current: previous },
    );
  }
  if (previous && input.replace !== true) {
    throw new CounterError("invalid_state", `Pesanan ini sudah memakai nomor ${previous}. Ganti nomor di pesanan ini?`, { reason: "replace_confirm", current: previous });
  }
  // The order's CRM trigger announces the change, so the relay credits the new number.
  await ctx.db.updateTable("orders").set({ customer_phone: phone, customer_phone_origin: "cashier" }).where("id", "=", order.id).execute();
  await ctx.db
    .deleteFrom("counter_member_proofs")
    .where("merchant_id", "=", ctx.device.merchantId)
    .where("store_id", "=", ctx.device.storeId)
    .where("order_id", "=", order.id)
    .execute();
  // Counted for the earning anomaly in the shift open on this till (PM on #610); a replacement shows on
  // the shift page (QA M1).
  await recordCustomerNumberEvent(ctx, { orderId: order.id, source: "lookup", orderShiftId: order.shift_id, phoneMasked: maskPhone(phone), previousPhoneMasked: previous });
  return { orderId: order.id, phone: maskPhone(phone) };
}

/**
 * "Cari" on a table bill (#611, ADR-081): the number is kept on the bill and, once the bill is paid in
 * full, goes on every order of the bill with no number of its own (`settle`). An order's own number is
 * never replaced (PM rule 2). The bill's number follows the order's rules (#610): a proven one is
 * replaced only by a proof, an unproven one only after the cashier confirms, a member voucher keeps its
 * owner's number. Taken under the bill's lock, as payments are.
 */
export async function attachBillNumber(
  ctx: CounterContext,
  input: { tableSessionId: string; phone: string; replace?: boolean },
): Promise<{ tableSessionId: string; phone: string }> {
  requirePermission(ctx.actor, "order.create");
  await lockKey(ctx.db, `session:${input.tableSessionId}`);
  const bill = await billAtStore(ctx.db, ctx.device, input.tableSessionId, true);
  const phone = phoneOf(input.phone);
  if (bill.customer_phone === phone) return { tableSessionId: bill.id, phone: maskPhone(phone) };
  // Only a voucher on an order taking the bill's number owns it; a round's own voucher stays with its own number.
  const voucher = await voucherOwnsNumber(ctx.db, ctx.device, onBillNumber(bill).map((o) => o.id), ctx.now);
  if (voucher) throw voucher;
  const previous = bill.customer_phone ? maskPhone(bill.customer_phone) : null;
  if (bill.customer_phone_origin === "counter_proven") {
    throw new CounterError(
      "invalid_state",
      "Nomor di bill meja ini sudah dibuktikan tamu. Untuk menggantinya, pemilik nomor baru perlu membuktikan nomornya dengan kode WA atau QR member.",
      { reason: "proven_number", current: previous },
    );
  }
  if (previous && input.replace !== true) {
    throw new CounterError("invalid_state", `Bill meja ini sudah memakai nomor ${previous}. Ganti nomor di bill ini?`, { reason: "replace_confirm", current: previous });
  }
  const eventOrder = billEventOrder(bill);
  if (!eventOrder) {
    throw new CounterError(
      "invalid_state",
      bill.orders.length ? "Semua pesanan di meja ini sudah punya nomor sendiri." : "Belum ada pesanan di bill meja ini.",
      { reason: bill.orders.length ? "all_numbered" : "empty_bill" },
    );
  }
  await ctx.db.updateTable("table_sessions").set({ customer_phone: phone, customer_phone_origin: "cashier" }).where("id", "=", bill.id).execute();
  await ctx.db
    .deleteFrom("counter_member_proofs")
    .where("merchant_id", "=", ctx.device.merchantId)
    .where("store_id", "=", ctx.device.storeId)
    .where("table_session_id", "=", bill.id)
    .execute();
  // One event per bill, so the shift's earning anomaly counts a payment once (PM rule 7).
  await recordCustomerNumberEvent(ctx, { orderId: eventOrder.id, source: "lookup", orderShiftId: eventOrder.shift_id, phoneMasked: maskPhone(phone), previousPhoneMasked: previous });
  return { tableSessionId: bill.id, phone: maskPhone(phone) };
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
  input: { target: MemberTarget; phone?: unknown; code?: unknown; memberToken?: unknown },
  now: Date,
): Promise<MemberView> {
  requirePermission(actor, "order.create");
  const target = await targetAtStore(db, device, input.target, true);
  await requireLiveProgram(db, device.merchantId);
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
  // the order's points away from the voucher's owner. Said as the till can act on it (QA m1 on #610).
  if (target.phone !== phone) {
    const voucher = await voucherOwnsNumber(db, device, target.orderIds, now);
    if (voucher) throw voucher;
  }
  // The order, or the bill's first order taking its number, that a change of number is written for.
  const eventOrder = target.order ?? (target.bill ? billEventOrder(target.bill) : null);
  await db.transaction().execute(async (trx) => {
    // The bill's lock, as "Cari" and a payment take it: a proof cannot land after settle copied the number (Hermes on #652).
    // Then read again: a bill paid while the guest typed the code takes no number now.
    if (target.bill) {
      await lockKey(trx, `session:${target.bill.id}`);
      await billAtStore(trx, device, target.bill.id, true);
    }
    // The order collects the points of the number the guest proved, as the receipt field does (#402);
    // a bill keeps it for its orders with no number of their own (#611).
    // Proved: only another proof replaces it (QA M1 on #610). A replacement is an event and an audit row.
    if (target.phone !== phone || target.origin !== "counter_proven") {
      const set = { customer_phone: phone, customer_phone_origin: "counter_proven" };
      if (target.bill) await trx.updateTable("table_sessions").set(set).where("id", "=", target.bill.id).execute();
      else await trx.updateTable("orders").set(set).where("id", "=", target.order!.id).execute();
    }
    if (target.phone !== phone && eventOrder) {
      await recordCustomerNumberEvent(
        { db: trx, device, actor, now },
        { orderId: eventOrder.id, source: "proof", orderShiftId: eventOrder.shift_id, phoneMasked: maskPhone(phone), previousPhoneMasked: target.phone ? maskPhone(target.phone) : null },
      );
    }
    if (!member) return;
    await trx
      .insertInto("counter_member_proofs")
      .values({
        merchant_id: device.merchantId,
        store_id: device.storeId,
        order_id: target.order?.id ?? null,
        table_session_id: target.bill?.id ?? null,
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
  if (!member) return { verified: true, phone: maskPhone(phone), member: null, ...(target.bill ? { bill: billNote({ ...target.bill, customer_phone: phone }, await liveProgram(db, device.merchantId)) } : {}) };
  return memberView(db, device, actor, input.target, now);
}

// ---------------------------------------------------------------- What the cashier sees

/** A voucher or reward the order cannot take now: `why` in the cashier's words (M5 on #607). */
export interface Usable {
  usable: boolean;
  why: string | null;
}

/** `orderId`: the order the voucher sits on, which on a table bill is one of its orders (#611). */
export type AppliedVoucher = { discountId: string; orderId: string; name: string; amount: number; removable: boolean };

/**
 * On a table bill (#611, PM rule 8): what the bill's number earns on, the bill's orders with no number of
 * their own, and how many orders keep a number of their own.
 */
export type BillNote = { amount: number; ownNumber: number; stampMinSpend?: number };

export type MemberView = (
  | {
      verified: false;
      /** The number on the order or bill, masked, and the member voucher already on it (M3 on #607). */
      phone: string | null;
      applied: AppliedVoucher | null;
    }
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
        vouchers: ({ code: string; name: string; discountType: string; value: number; maxDiscount: number | null; minSpend: number; expiresAt: Date } & Usable)[];
        rewards: ({ programId: string; name: string; pointsCost: number; affordable: boolean } & Usable)[];
      };
      /**
       * The member voucher on this order, when there is one: only one per order (ADR-035). `removable`
       * when it was used at the till; a guest's own voucher from Servana Order stays (ADR-077).
       */
      applied: AppliedVoucher | null;
    }
) & { bill?: BillNote };

const rp = (value: number) => `Rp${value.toLocaleString("id-ID")}`;

/** A reward tapped while the programme is a stamp card (Hermes on #607): stamps buy nothing from the catalogue (ADR-075). */
export const STAMP_MODE_REFUSAL = "Program ini memakai kartu stempel: voucher keluar sendiri saat kartu penuh, tidak ditukar dengan poin.";

/**
 * A voucher or reward refusal in the cashier's words (M5 on #607). CRM's own sentences are written for
 * the guest ("ke keranjang", "Masuk dengan nomor HP"); the till names what to do at the till.
 */
export function cashierRefusal(code: string, fallback: string, order: { subtotal: number; minSpend?: number; bill?: boolean }): string {
  // On a table bill the voucher is worked out on the whole bill (#611, QA #656), so the till says "bill".
  const here = order.bill ? "bill ini" : "pesanan ini";
  const where = order.bill ? "bill" : "pesanan";
  switch (code) {
    case "not_owner":
      return `Voucher ini milik pelanggan lain, bukan nomor yang terverifikasi di ${here}.`;
    case "identify":
    case "verification_required":
      return "Verifikasi pelanggan dulu (kode WhatsApp atau QR member).";
    case "per_customer":
      return "Pelanggan ini sudah memakai voucher ini.";
    case "free_dish_missing":
      return `Menu yang digratiskan voucher ini belum ada di ${where}. Tambahkan menunya ke pesanan dulu.`;
    case "zero":
      return `Voucher ini tidak memberi potongan untuk ${here}.`;
    case "tier":
    case "tier_too_low":
      return "Voucher ini untuk level pelanggan yang lebih tinggi.";
    case "stamp_mode":
      return STAMP_MODE_REFUSAL;
    case "min_spend":
      // CRM's sentence names the minimum ("Minimal belanja Rp50.000 untuk voucher ini."); the till adds the order's, or the bill's.
      return `${order.minSpend ? `Minimal belanja ${rp(order.minSpend)} untuk voucher ini.` : fallback} ${order.bill ? "Bill ini" : "Pesanan ini"} ${rp(order.subtotal)}.`;
    default:
      return fallback;
  }
}

async function liveProof(db: Kysely<DB>, device: CounterDevice, target: MemberTarget, now: Date) {
  return db
    .selectFrom("counter_member_proofs")
    .select(["customer_id", "expires_at"])
    .where("merchant_id", "=", device.merchantId)
    .where("store_id", "=", device.storeId)
    .$if("tableSessionId" in target, (q) => q.where("table_session_id", "=", (target as { tableSessionId: string }).tableSessionId))
    .$if("orderId" in target, (q) => q.where("order_id", "=", (target as { orderId: string }).orderId))
    .where("expires_at", ">", now)
    .orderBy("created_at", "desc")
    .executeTakeFirst();
}

/** The member voucher on the order, or on any order of a bill: one per payment (#611). */
async function memberDiscount(db: Kysely<DB>, orderIds: string[]) {
  if (!orderIds.length) return undefined;
  return db
    .selectFrom("order_discounts")
    .select(["id", "order_id", "name", "amount", "applied_by", "crm_voucher_redemption_id"])
    .where("order_id", "in", orderIds)
    .where("crm_voucher_redemption_id", "is not", null)
    .executeTakeFirst();
}

/**
 * Whether the till can still take the member voucher off, as removeDiscount decides it (Hermes on #607):
 * used at the till, and assertChangeable's own guards read without locks (closed, paid, a guest paying
 * online, a QRIS open for the order or its table bill), so the Android shell reads the same answer the
 * DELETE gives. The redemption must still be held, or already given back: one committed by a payment,
 * or by the order owing nothing, is the guest's used voucher and DELETE answers member_voucher_locked
 * (QA C1).
 */
async function discountRemovable(db: Kysely<DB>, device: CounterDevice, applied: NonNullable<Awaited<ReturnType<typeof memberDiscount>>>, now: Date): Promise<boolean> {
  if (applied.applied_by === null) return false;
  if (!(await redemptionOpen(db, device.merchantId, applied.crm_voucher_redemption_id!, applied.order_id!))) return false;
  const order = await orderAtStore(db, device, applied.order_id!);
  return !(await changeBlock({ db, device, now }, order, "discount", false)).block;
}

/** Whether removeDiscount can still give this redemption back: held, or released already. */
async function redemptionOpen(db: Kysely<DB>, merchantId: string, redemptionId: string, orderId: string): Promise<boolean> {
  const row = await crm(db)
    .selectFrom("crm_voucher_redemptions")
    .select("status")
    .where("id", "=", redemptionId)
    .where("merchant_id", "=", merchantId)
    .where("source_order_id", "=", orderId)
    .executeTakeFirst();
  return row?.status === "held" || row?.status === "released";
}

/**
 * The member's points, vouchers usable at this store and rewards, behind a live proof for this order.
 * Masked name and number only: no history, no ledger, no full number (#403).
 */
export async function memberView(db: Kysely<DB>, device: CounterDevice, actor: CounterActor, target: MemberTarget, now: Date): Promise<MemberView> {
  requirePermission(actor, "order.create");
  const on = await targetAtStore(db, device, target, false);
  const extra = on.bill ? { bill: billNote(on.bill, await liveProgram(db, device.merchantId)) } : {};
  const proof = await liveProof(db, device, target, now);
  const member = proof ? await activeMember(db, device.merchantId, proof.customer_id) : undefined;
  const phone = member ? await memberPhone(db, device.merchantId, member.id) : null;
  // Any member voucher on the bill shows: there is one per payment, whichever order it sits on.
  const applied = await memberDiscount(db, on.bill ? on.bill.orders.map((o) => o.id) : on.orderIds);
  const appliedView = applied
    ? { discountId: applied.id, orderId: applied.order_id!, name: applied.name, amount: Number(applied.amount), removable: await discountRemovable(db, device, applied, now) }
    : null;
  // No proof, or erased since the proof (R7): nothing of the member to show. The order's own number
  // (masked) and the voucher already on it still are, so paying from Pesanan shows them (M3 on #607).
  if (!proof || !member || !phone) return { verified: false, phone: on.phone ? maskPhone(on.phone) : null, applied: appliedView, ...extra };
  const loyalty = await guestLoyalty(crm(db), {
    merchantId: device.merchantId,
    storeId: device.storeId,
    phone,
    now,
    rewardOnSale: stampRewardOnSale(db, device.merchantId, device.storeId),
  });
  const m = loyalty.member;
  const fits = await whatFits(db, device, on.bill ? billFit(on.bill) : { ...on.order!, orderIds: [on.order!.id] }, member, m?.vouchers ?? [], m?.rewards ?? []);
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
      vouchers: (m?.vouchers ?? []).map((v) => ({
        code: v.code,
        name: v.name,
        discountType: v.discountType,
        value: v.value,
        maxDiscount: v.maxDiscount,
        minSpend: v.minSpend,
        expiresAt: v.expiresAt,
        ...fits.vouchers.get(v.code)!,
      })),
      rewards: (m?.rewards ?? []).map((r) => ({ programId: r.programId, name: r.name, pointsCost: r.pointsCost, affordable: r.affordable, ...fits.rewards.get(r.programId)! })),
    },
    applied: appliedView,
    ...extra,
  };
}

/** What the order is read for when deciding whether a voucher or reward fits it. */
type FitOrder = {
  /** The order the voucher would sit on; null for a bill with no order on its number. */
  id: string | null;
  channel: string;
  subtotal: unknown;
  discount_total: unknown;
  /** The orders whose lines and discounts count: the one order, or the whole bill (#611). */
  orderIds: string[];
  /** The most the carrying order can take, for a bill (#611). */
  cap?: number;
  empty?: boolean;
  /** A table bill: the till speaks of the bill, not one order (#611, QA #656). */
  bill?: boolean;
};

/**
 * One answer to "can this order take it now", for the member view's `usable`/`why` and for "Pakai"
 * and "Tukar" themselves (M5 and Hermes on #607): the order-level refusals (`secondVoucherRefusal`)
 * first, then what `checkVoucher` says of the voucher, or of the reward's programme, in the cashier's
 * words. The view and the tap call this, so the button can never be on for a tap that refuses. The
 * hold checks the voucher again under its lock; that only catches a change in between.
 */
async function fitsOrder(db: Kysely<DB>, device: CounterDevice, order: FitOrder) {
  const { lines, dishPrice } = await orderCart(db, order.orderIds);
  const second = order.id ? await secondVoucherRefusal(db, order.orderIds, order.cap !== undefined) : billWithoutCarrier(order.empty === true);
  const subtotal = Number(order.subtotal);
  return { order, lines, dishPrice, subtotal, discountBase: Math.max(0, subtotal - Number(order.discount_total)), second, db, device };
}

type Fit = Awaited<ReturnType<typeof fitsOrder>>;
type Refusal = { reason: string; why: string };

const fitsNothing = (refusal: Refusal | null): Usable => (refusal ? { usable: false, why: refusal.why } : { usable: true, why: null });

async function whatWouldRefuse(
  fit: Fit,
  member: { id: string; tier_rank: number | null },
  what: { voucher: string } | { reward: { programId: string; pointsCost: number; affordable: boolean } },
): Promise<Refusal | null> {
  if (fit.second) return fit.second;
  const { db, device, order, subtotal, discountBase, lines, dishPrice } = fit;
  const c = crm(db);
  if ("voucher" in what) {
    const check = await checkVoucher(c, {
      merchantId: device.merchantId,
      code: what.voucher,
      customerId: member.id,
      customerTierRank: member.tier_rank ?? 0,
      storeId: device.storeId,
      channel: order.channel,
      subtotal,
      discountBase,
      lines,
      dishPrice,
      orderId: order.id,
      discountCap: order.cap,
    });
    return check.ok ? null : { reason: check.code, why: cashierRefusal(check.code, check.reason, { subtotal, bill: order.bill }) };
  }
  const r = what.reward;
  if (!r.affordable) return { reason: "points", why: pointsShortRefusal(r.pointsCost) };
  // The voucher a reward buys does not exist yet, so its programme is checked against the order.
  const program = await getVoucherProgram(c, device.merchantId, r.programId);
  if (!program) return { reason: "not_found", why: "Hadiah ini sedang tidak tersedia." };
  if (program.minTierRank > (member.tier_rank ?? 0)) return { reason: "tier_too_low", why: cashierRefusal("tier_too_low", "", { subtotal, bill: order.bill }) };
  if (program.channels && !program.channels.includes(order.channel)) return { reason: "channel", why: "Hadiah ini tidak berlaku untuk jenis pesanan ini." };
  if (subtotal < program.minSpend) return { reason: "min_spend", why: cashierRefusal("min_spend", "", { subtotal, minSpend: program.minSpend, bill: order.bill }) };
  if (computeDiscount(program, discountBase, lines, dishPrice) === null) {
    return { reason: "free_dish_missing", why: `Menu yang digratiskan hadiah ini belum ada di ${order.bill ? "bill" : "pesanan"}. Tambahkan menunya ke pesanan dulu.` };
  }
  return null;
}

/** `whatWouldRefuse` for each of the member's vouchers and rewards, for the member view. */
async function whatFits(
  db: Kysely<DB>,
  device: CounterDevice,
  order: FitOrder,
  member: { id: string; tier_rank: number | null },
  vouchers: readonly { code: string }[],
  rewards: readonly { programId: string; pointsCost: number; affordable: boolean }[],
) {
  const fit = await fitsOrder(db, device, order);
  const out = { vouchers: new Map<string, Usable>(), rewards: new Map<string, Usable>() };
  // One at a time: each is a few reads on one connection, and a guest has a handful (Hermes' nit on #607).
  for (const v of vouchers) out.vouchers.set(v.code, fitsNothing(await whatWouldRefuse(fit, member, { voucher: v.code })));
  for (const r of rewards) out.rewards.set(r.programId, fitsNothing(await whatWouldRefuse(fit, member, { reward: r })));
  return out;
}

/** A reward as the view lists it, read for "Tukar": its cost and whether the member has the points now. */
async function rewardForTap(ctx: CounterContext, customerId: string, programId: string) {
  const c = crm(ctx.db);
  const program = await getVoucherProgram(c, ctx.device.merchantId, programId);
  const customer = await c
    .selectFrom("crm_customers")
    .select("points_balance")
    .where("merchant_id", "=", ctx.device.merchantId)
    .where("id", "=", customerId)
    .executeTakeFirst();
  // No programme: whatWouldRefuse says it is not available. redeemReward still decides under its lock.
  const pointsCost = program?.pointsCost ?? 0;
  return { programId, pointsCost, affordable: Number(customer?.points_balance ?? 0) >= pointsCost };
}

/** The tap's refusal, in the same sentence the view showed. */
function refuse(refusal: Refusal | null) {
  if (!refusal) return;
  const second = refusal.reason === "one_voucher" || refusal.reason === "bill_promo";
  throw new CounterError(second ? "invalid_state" : "unprocessable", refusal.why, { reason: refusal.reason });
}

// ---------------------------------------------------------------- Using a voucher

/** The order's lines as CRM's voucher check reads them, with what the dish promos left (ADR-044). */
async function orderCart(db: Kysely<DB>, orderIds: string[]): Promise<{ lines: CartLine[]; dishPrice: (dishId: string) => number | null }> {
  if (!orderIds.length) return { lines: [], dishPrice: () => null };
  const items = await db
    .selectFrom("order_items")
    .select(["id", "parent_order_item_id", "dish_id", "customization_option_id", "depth", "qty", "unit_price", "line_total"])
    .where("order_id", "in", orderIds)
    .where("voided_at", "is", null)
    .execute();
  const promos = await db.selectFrom("order_discounts").select(["order_item_id", "amount"]).where("order_id", "in", orderIds).where("order_item_id", "is not", null).execute();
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
  refuseOnBill(order);
  await assertChangeable(ctx, order, "discount");
  const fit = await fitsOrder(ctx.db, ctx.device, { ...order, orderIds: [order.id] });
  const { member, program } = await provenMember(ctx, { orderId: order.id });
  return { order, fit, member, program };
}

/**
 * A table bill's voucher (#611, PM rule 4): the bill under its lock, its live proof and member, and the
 * order the voucher would sit on, locked and changeable. Refusals that are the bill's (a voucher or promo
 * on any of its orders, no order on the bill's number) come from `whatWouldRefuse`.
 */
async function billRedeemable(ctx: CounterContext, sessionId: string) {
  requirePermission(ctx.actor, "order.create");
  await lockKey(ctx.db, `session:${sessionId}`);
  const bill = await billAtStore(ctx.db, ctx.device, sessionId, true);
  const target = billFit(bill);
  const order = target.id ? await lockOrder(ctx, target.id) : null;
  if (order) await assertChangeable(ctx, order, "discount");
  const fit = await fitsOrder(ctx.db, ctx.device, target);
  const { member, program } = await provenMember(ctx, { tableSessionId: sessionId });
  // No order on the bill's number: nothing can carry the voucher, so the tap stops here (Hermes on #652).
  if (!order) {
    const why = billWithoutCarrier(target.empty === true);
    throw new CounterError("unprocessable", why.why, { reason: why.reason });
  }
  return { order, fit, member, program };
}

/** The live proof's member and the programme (R2, R7). */
async function provenMember(ctx: CounterContext, target: MemberTarget) {
  const proof = await liveProof(ctx.db, ctx.device, target, ctx.now);
  if (!proof) {
    throw new CounterError("forbidden", "Verifikasi pelanggan dulu (kode WhatsApp atau QR member).", { reason: "verification_required" });
  }
  const member = await activeMember(ctx.db, ctx.device.merchantId, proof.customer_id);
  if (!member) throw new CounterError("not_found", "Pelanggan tidak ditemukan.", { reason: "member_gone" });
  const program = await requireLiveProgram(ctx.db, ctx.device.merchantId);
  return { member, program };
}

/** Why a bill with no order on its number takes no voucher: the discount would land on someone else's order. */
function billWithoutCarrier(empty: boolean): Refusal {
  return empty
    ? { reason: "empty_bill", why: "Belum ada pesanan di bill meja ini." }
    : { reason: "all_numbered", why: "Semua pesanan di meja ini sudah punya nomor sendiri, jadi voucher tidak bisa dipasang di bill ini." };
}

/** Why a second member voucher is refused, wherever the till asks. */
export const ONE_VOUCHER_REFUSAL = "Pesanan ini sudah memakai voucher pelanggan. Satu voucher per pesanan.";

/** The same on a table bill: one voucher per payment (#611, PM rule 4). */
export const ONE_BILL_VOUCHER_REFUSAL = "Bill meja ini sudah memakai voucher pelanggan. Satu voucher per bill.";

/** Why a member voucher waits while the order carries a bill promo (ADR-035). Quoted in docs/COUNTER_API.md. */
export const BILL_PROMO_REFUSAL = "Pesanan ini sudah memakai promo. Voucher pelanggan tidak bisa digabung dengan promo.";

/** Why a reward the member cannot afford is refused. Quoted in docs/COUNTER_API.md. */
export const pointsShortRefusal = (cost: number) => `Poin kurang: perlu ${cost.toLocaleString("id-ID")} poin.`;

/** One bill-level discount per order: a member's voucher or a bill promo, never both (ADR-035). */
async function secondVoucherRefusal(db: Kysely<DB>, orderIds: string[], bill: boolean): Promise<Refusal | null> {
  if (await memberDiscount(db, orderIds)) {
    // No "Hapus dulu" here: the voucher on the order may be one the till cannot remove (the guest's own,
    // or the guest is paying online). The panel says so only beside a Hapus it shows (QA N1 on #607).
    return { reason: "one_voucher", why: bill ? ONE_BILL_VOUCHER_REFUSAL : ONE_VOUCHER_REFUSAL };
  }
  // A guest's QR order paid at the counter can carry a bill promo from Servana Order; it stays, and the voucher waits.
  const billPromo = await db
    .selectFrom("order_discounts")
    .select("id")
    .where("order_id", "in", orderIds)
    .where("promotion_id", "is not", null)
    .where("order_item_id", "is", null)
    .executeTakeFirst();
  if (billPromo) return { reason: "bill_promo", why: BILL_PROMO_REFUSAL };
  return null;
}

/** Holds the voucher for the order and puts its discount on the bill. Committed when the order is paid. */
async function holdOnOrder(
  ctx: CounterContext,
  order: Awaited<ReturnType<typeof lockOrder>>,
  customer: { id: string; tier_rank: number | null },
  code: string,
  fit: Fit,
) {
  const { lines, dishPrice, subtotal, discountBase } = fit;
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
      discountBase,
      // A table bill's voucher is worked out on the bill and sits on one of its orders (#611).
      discountCap: fit.order.cap,
      lines,
      dishPrice,
      now: ctx.now,
      orderId: order.id,
      // Committed when the counter is paid, released when the order is cancelled, the shift or day is
      // closed with the order still open, or the store's payment timeout plus a business day has passed
      // (Hermes on #607): an abandoned order never keeps the guest's voucher.
      holdUntil: await tillHoldUntil(ctx.db, ctx.device.storeId, ctx.now),
    });
  } catch (error) {
    // Another order took the same personal voucher at the same moment (crm_voucher_redemptions_voucher_uq).
    if ((error as { code?: string }).code === "23505") throw new CounterError("unprocessable", VOUCHER_HELD_MESSAGE, { reason: "held" });
    throw error;
  }
  if (!hold.ok) throw new CounterError("unprocessable", cashierRefusal(hold.code, hold.reason, { subtotal, bill: fit.order.bill }), { reason: hold.code });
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
  const { order, fit, member } = await redeemable(ctx, input.orderId);
  refuse(await whatWouldRefuse(fit, member, { voucher: input.code }));
  await holdOnOrder(ctx, order, member, input.code, fit);
  return getOrder(ctx.db, ctx.device.storeId, order.id, ctx.now);
}

/** "Pakai" on a table bill: one voucher for the whole payment (#611, PM rule 4). Answers the bill. */
export async function applyBillVoucher(ctx: CounterContext, input: { tableSessionId: string; code: string }) {
  const { order, fit, member } = await billRedeemable(ctx, input.tableSessionId);
  refuse(await whatWouldRefuse(fit, member, { voucher: input.code }));
  await holdOnOrder(ctx, order, member, input.code, fit);
  return getTableSession(ctx.db, ctx.device.storeId, input.tableSessionId, ctx.now);
}

/**
 * "Tukar" on a reward (R8–R9): the points buy the voucher and it goes on the order in one transaction,
 * so a voucher the order cannot use spends nothing. The key makes a repeat buy nothing twice.
 */
export async function redeemMemberReward(ctx: CounterContext, input: { orderId: string; programId: string; idempotencyKey: string }) {
  const { order, fit, member, program } = await redeemable(ctx, input.orderId);
  const pointsSpent = await buyReward(ctx, { order, fit, member, program }, input);
  return { ...(await getOrder(ctx.db, ctx.device.storeId, order.id, ctx.now)), pointsSpent };
}

/** "Tukar" on a table bill (#611): the voucher the points buy is the bill's one voucher. Answers the bill. */
export async function redeemBillReward(ctx: CounterContext, input: { tableSessionId: string; programId: string; idempotencyKey: string }) {
  const found = await billRedeemable(ctx, input.tableSessionId);
  const pointsSpent = await buyReward(ctx, found, input);
  return { ...(await getTableSession(ctx.db, ctx.device.storeId, input.tableSessionId, ctx.now)), pointsSpent };
}

async function buyReward(
  ctx: CounterContext,
  { order, fit, member, program }: { order: Awaited<ReturnType<typeof lockOrder>>; fit: Fit; member: { id: string; tier_rank: number | null }; program: { mode: LoyaltyMode } },
  input: { programId: string; idempotencyKey: string },
): Promise<number> {
  // Before the points are read: a stamp card has no points to fall short of (Hermes on #607).
  if (program.mode === "stamps") throw new CounterError("unprocessable", STAMP_MODE_REFUSAL, { reason: "stamp_mode" });
  refuse(await whatWouldRefuse(fit, member, { reward: await rewardForTap(ctx, member.id, input.programId) }));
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
    if (error instanceof CrmError) throw new CounterError("unprocessable", cashierRefusal(error.code, error.message, { subtotal: fit.subtotal, bill: fit.order.bill }), { reason: error.code });
    throw error;
  }
  await holdOnOrder(ctx, order, member, bought.code, fit);
  return bought.pointsSpent;
}

// ---------------------------------------------------------------- A code made over WhatsApp (#745 part d2)

/** Words for a code the till cannot use, one per reason (the design's "hangus", "terpakai", "diganti"). */
export const WA_CODE_REFUSAL = {
  wa_code_unknown: "Kode tidak dikenal. Periksa kodenya, atau minta tamu mengirim TUKAR lagi.",
  wa_code_used: "Kode ini sudah dipakai.",
  wa_code_cancelled: "Kode ini sudah diganti dengan kode yang lebih baru. Minta tamu menunjukkan yang terbaru.",
  wa_code_expired: "Kode sudah hangus. Minta tamu mengirim TUKAR lagi.",
  wa_code_other_store: "Kode ini dibuat untuk cabang lain. Minta tamu mengirim TUKAR dari cabang ini.",
} as const;

export type WaCodeLookup =
  | { state: "off" }
  | { state: "none" }
  | { state: "code"; code?: string; reward: string; pointsCost: number; expiresAt: string; expired: false; serverNow: string }
  | { state: "code"; expired: true; expiresAt: string; serverNow: string };

/**
 * The code a number made, for the cashier who searched the number (design f2-counter-tukar). The latest code
 * that is neither used nor replaced: live, or lapsed up to an hour ago so "hangus" can be said. A number with no
 * member and a member with no code answer the same "none". Rate limited on its own budget (`counter_wa_code_device`, 60 per 15 minutes), so one Cari does not spend two lookups.
 */
export async function lookupWaCode(db: Kysely<DB>, device: CounterDevice, actor: CounterActor, rawPhone: unknown, now: Date, reveal = false): Promise<WaCodeLookup> {
  requirePermission(actor, "order.create");
  const phone = phoneOf(rawPhone);
  if (!(await liveProgram(db, device.merchantId))) return { state: "off" };
  await limit(db, "counter_wa_code_device", device.id, now, "Terlalu banyak pencarian dari perangkat ini. Coba lagi sebentar lagi.");
  const customerId = await memberIdForPhone(crm(db), device.merchantId, phone);
  if (!customerId) return { state: "none" };
  const row = await crm(db)
    .selectFrom("crm_wa_redeem_codes as w")
    .innerJoin("crm_voucher_programs as p", (join) => join.onRef("p.id", "=", "w.program_id").onRef("p.merchant_id", "=", "w.merchant_id"))
    .select(["w.id", "w.code", "w.expires_at", "p.points_cost", "p.name"])
    .where("w.merchant_id", "=", device.merchantId)
    .where("w.customer_id", "=", customerId)
    // This branch only: a code made at another one is redeemed nowhere here, so the guest sends TUKAR again (as redeemWaCode refuses).
    .where((eb) => eb.or([eb("w.store_id", "is", null), eb("w.store_id", "=", device.storeId)]))
    .where("w.used_at", "is", null)
    .where("w.cancelled_at", "is", null)
    .where("w.expires_at", ">", new Date(now.getTime() - 60 * 60_000))
    .orderBy("w.created_at", "desc")
    .executeTakeFirst();
  if (!row) return { state: "none" };
  // The cashier hears the code from the guest; only a manager may read it here, and each reading is audited (PM CRM option A).
  let shown: string | undefined;
  if (reveal) {
    requirePermission(actor, "order.discount");
    shown = row.code;
    await db
      .insertInto("settings_audit_log")
      .values({
        merchant_id: device.merchantId,
        store_id: device.storeId,
        table_name: "crm_wa_redeem_codes",
        record_id: row.id,
        changed_by: actor.membershipId,
        changed_via: "counter",
        device_id: device.id,
        old_value: null,
        new_value: JSON.stringify({ reason: "wa_code_revealed", phone: maskPhone(phone), reward: row.name }) as unknown as Json,
        created_at: now,
      })
      .execute();
  }
  // A lapsed code is told as lapsed and nothing more: its cost is not one the till can use (the screen says "hangus").
  if (row.expires_at <= now) return { state: "code", expired: true, expiresAt: row.expires_at.toISOString(), serverNow: now.toISOString() };
  return { state: "code", ...(shown ? { code: shown } : {}), reward: row.name, pointsCost: row.points_cost ?? 0, expiresAt: row.expires_at.toISOString(), expired: false, serverNow: now.toISOString() };
}

/**
 * "Pakai" on a guest's WhatsApp code (or the manual field): the code is the proof of the number, the reward it
 * names is bought and put on the order as a voucher, and the code is marked used, all in this command's
 * transaction. The points leave here, not when the code was made, and the balance and the reward are read
 * again (redeemReward). The purchase key comes from the code, so no repeat of the command, with any
 * command id, takes points twice. Orders only; a table bill takes the same in a later part.
 */
export async function redeemWaCode(ctx: CounterContext, input: { orderId: string; code: string }) {
  requirePermission(ctx.actor, "order.create");
  const { db, device, now } = ctx;
  // No try counter here: a command runs in one transaction, and a refusal rolls a counter back. The code is 8 of 32 characters (about 10^12) and one device is the only caller.
  const code = input.code.trim().toUpperCase();
  const row = await crm(db)
    .selectFrom("crm_wa_redeem_codes")
    .selectAll()
    .where("merchant_id", "=", device.merchantId)
    .where("code", "=", code)
    .forUpdate()
    .executeTakeFirst();
  const refuseWith = (reason: keyof typeof WA_CODE_REFUSAL) => new CounterError("unprocessable", WA_CODE_REFUSAL[reason], { reason });
  if (!row) throw refuseWith("wa_code_unknown");
  if (row.used_at) throw refuseWith("wa_code_used");
  if (row.cancelled_at) throw refuseWith("wa_code_cancelled");
  if (row.expires_at <= now) throw refuseWith("wa_code_expired");
  if (row.store_id && row.store_id !== device.storeId) throw refuseWith("wa_code_other_store");
  const order = await orderAtStore(db, device, input.orderId);
  const member = await activeMember(db, device.merchantId, row.customer_id);
  if (!member) throw new CounterError("not_found", "Pelanggan tidak ditemukan.", { reason: "member_gone" });
  const phone = await memberPhone(db, device.merchantId, row.customer_id);
  if (!phone) throw new CounterError("unprocessable", "Pelanggan ini belum punya nomor HP.", { reason: "member_no_phone" });
  if (order.customer_phone !== phone) {
    const voucher = await voucherOwnsNumber(db, device, [order.id], now);
    if (voucher) throw voucher;
  }
  // The proof the rest of the panel reads, written first; a refusal below rolls it back with the command.
  if (order.customer_phone !== phone || order.customer_phone_origin !== "counter_proven") {
    await db.updateTable("orders").set({ customer_phone: phone, customer_phone_origin: "counter_proven" }).where("id", "=", order.id).execute();
  }
  if (order.customer_phone !== phone) {
    await recordCustomerNumberEvent(
      { db, device, actor: ctx.actor, now },
      { orderId: order.id, source: "proof", orderShiftId: order.shift_id, phoneMasked: maskPhone(phone), previousPhoneMasked: order.customer_phone ? maskPhone(order.customer_phone) : null },
    );
  }
  // One live proof per order, as attachOrderNumber leaves it: the old ones may name another member.
  await db.deleteFrom("counter_member_proofs").where("merchant_id", "=", device.merchantId).where("store_id", "=", device.storeId).where("order_id", "=", order.id).execute();
  await db
    .insertInto("counter_member_proofs")
    .values({
      merchant_id: device.merchantId,
      store_id: device.storeId,
      order_id: order.id,
      table_session_id: null,
      customer_id: member.id,
      method: "wa_code",
      device_id: device.id,
      membership_id: ctx.actor.membershipId,
      created_at: now,
      expires_at: new Date(now.getTime() + PROOF_MINUTES * 60_000),
    })
    .execute();
  // The guest wrote from this number to make the code, so the number is theirs: verified, as a right OTP does.
  await markPhoneVerified(crm(db), device.merchantId, phone, now, stampRewardOnSale(db, device.merchantId, device.storeId));
  const found = await redeemable(ctx, order.id);
  const pointsSpent = await buyReward(ctx, found, { programId: row.program_id, idempotencyKey: `wa-code:${row.id}` });
  await crm(db).updateTable("crm_wa_redeem_codes").set({ used_at: now, used_order_id: order.id }).where("merchant_id", "=", device.merchantId).where("id", "=", row.id).execute();
  return { ...(await getOrder(db, device.storeId, order.id, now)), pointsSpent };
}
