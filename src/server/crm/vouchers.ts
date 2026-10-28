import { randomInt } from "node:crypto";
import { sql } from "kysely";
import type { CartLine } from "./contracts";
import { isVerified } from "./customers";
import { inTransaction, toInt, type CrmConn, type CrmTx } from "./db";
import { CrmError } from "./errors";
import { debitPoints } from "./points";
import { ensureProgram } from "./program";
import { assertCustomerInScope, checkKnownIds, programInScope, type StoreScope } from "./scope";
import { notTestCustomer } from "./test-customers";

export const DISCOUNT_TYPES = ["percent", "amount", "free_dish"] as const;
export type DiscountType = (typeof DISCOUNT_TYPES)[number];
export type VoucherReason = "welcome" | "birthday" | "winback" | "reward" | "campaign" | "automation" | "manual" | "apology";

export interface VoucherProgram {
  id: string;
  name: string;
  discountType: DiscountType;
  value: number;
  maxDiscount: number | null;
  minSpend: number;
  freeDishId: string | null;
  storeIds: string[] | null;
  channels: string[] | null;
  sharedCode: string | null;
  validDays: number;
  startsAt: Date | null;
  endsAt: Date | null;
  usageLimit: number | null;
  perCustomerLimit: number;
  pointsCost: number | null;
  minTierRank: number;
  isActive: boolean;
}

export type VoucherProgramInput = Omit<VoucherProgram, "id">;

type ProgramRow = {
  id: string;
  name: string;
  discount_type: string;
  value: string | number;
  max_discount: string | number | null;
  min_spend: string | number;
  free_dish_id: string | null;
  store_ids: string[] | null;
  channels: string[] | null;
  shared_code: string | null;
  valid_days: number;
  starts_at: Date | null;
  ends_at: Date | null;
  usage_limit: number | null;
  per_customer_limit: number;
  points_cost: number | null;
  min_tier_rank: number;
  is_active: boolean;
};

function toProgram(row: ProgramRow): VoucherProgram {
  return {
    id: row.id,
    name: row.name,
    discountType: row.discount_type as DiscountType,
    value: toInt(row.value),
    maxDiscount: row.max_discount === null ? null : toInt(row.max_discount),
    minSpend: toInt(row.min_spend),
    freeDishId: row.free_dish_id,
    storeIds: row.store_ids,
    channels: row.channels,
    sharedCode: row.shared_code,
    validDays: row.valid_days,
    startsAt: row.starts_at,
    endsAt: row.ends_at,
    usageLimit: row.usage_limit,
    perCustomerLimit: row.per_customer_limit,
    pointsCost: row.points_cost,
    minTierRank: row.min_tier_rank,
    isActive: row.is_active,
  };
}

export function validateVoucherProgram(input: VoucherProgramInput): void {
  const name = input.name.trim();
  if (!name || name.length > 80) throw new CrmError("Nama voucher wajib diisi, maksimal 80 karakter.");
  // The form sends the type as free text; an unknown one would otherwise reach the table's CHECK.
  if (!(DISCOUNT_TYPES as readonly string[]).includes(input.discountType)) throw new CrmError("Pilih jenis diskon.");
  if (input.discountType === "percent" && !(Number.isInteger(input.value) && input.value >= 1 && input.value <= 100)) {
    throw new CrmError("Diskon persen harus antara 1 dan 100.");
  }
  if (input.discountType === "amount" && !(Number.isInteger(input.value) && input.value > 0)) {
    throw new CrmError("Potongan harus lebih dari Rp0.");
  }
  if (input.discountType === "free_dish" && !input.freeDishId) throw new CrmError("Pilih menu yang digratiskan.");
  if (input.maxDiscount !== null && !(Number.isInteger(input.maxDiscount) && input.maxDiscount > 0)) {
    throw new CrmError("Maksimal potongan harus lebih dari Rp0, atau dikosongkan.");
  }
  if (!Number.isInteger(input.minSpend) || input.minSpend < 0) throw new CrmError("Minimal belanja tidak valid.");
  if (input.sharedCode !== null && !/^[A-Z0-9]{3,20}$/.test(input.sharedCode)) {
    throw new CrmError("Kode voucher 3 sampai 20 huruf besar atau angka, tanpa spasi.");
  }
  if (!Number.isInteger(input.validDays) || input.validDays < 1 || input.validDays > 365) {
    throw new CrmError("Masa berlaku voucher 1 sampai 365 hari.");
  }
  if (input.startsAt && input.endsAt && input.startsAt >= input.endsAt) throw new CrmError("Tanggal selesai harus setelah tanggal mulai.");
  if (input.usageLimit !== null && !(Number.isInteger(input.usageLimit) && input.usageLimit > 0)) {
    throw new CrmError("Kuota total harus lebih dari 0, atau dikosongkan.");
  }
  if (!Number.isInteger(input.perCustomerLimit) || input.perCustomerLimit < 1) throw new CrmError("Batas per pelanggan minimal 1.");
  if (input.pointsCost !== null && !(Number.isInteger(input.pointsCost) && input.pointsCost > 0)) {
    throw new CrmError("Harga poin harus lebih dari 0, atau dikosongkan.");
  }
}

/**
 * The merchant's saved voucher programmes with their numbers. With a scope, programmes valid only at other
 * stores are left out, "issued" counts vouchers of customers who ordered at the scope's stores, and
 * "used" counts redemptions on orders placed at those stores.
 */
export async function listVoucherPrograms(db: CrmConn, merchantId: string, scope: StoreScope = null) {
  const stores = scope ? [...scope] : null;
  const issuedTo = stores
    ? sql`AND EXISTS (SELECT 1 FROM crm_orders so WHERE so.merchant_id = v.merchant_id AND so.customer_id = v.customer_id AND so.store_id = ANY(${stores}::uuid[]))`
    : sql``;
  const usedAt = stores
    ? sql`AND EXISTS (SELECT 1 FROM crm_orders so WHERE so.merchant_id = r.merchant_id AND so.source_order_id = r.source_order_id AND so.store_id = ANY(${stores}::uuid[]))`
    : sql``;
  // A test customer's vouchers are in none of the numbers (ADR-079).
  const issuedReal = notTestCustomer(merchantId, "v.customer_id");
  const usedReal = notTestCustomer(merchantId, "r.customer_id");
  const rows = await db
    .selectFrom("crm_voucher_programs as p")
    .selectAll("p")
    .select([
      sql<string>`(SELECT count(*) FROM crm_vouchers v WHERE v.program_id = p.id AND ${issuedReal} ${issuedTo})`.as("issued"),
      sql<string>`(SELECT count(*) FROM crm_voucher_redemptions r WHERE r.program_id = p.id AND r.status = 'committed' AND ${usedReal} ${usedAt})`.as("used"),
      sql<string>`(SELECT coalesce(sum(discount_amount), 0) FROM crm_voucher_redemptions r WHERE r.program_id = p.id AND r.status = 'committed' AND ${usedReal} ${usedAt})`.as(
        "discount_total",
      ),
    ])
    .where("p.merchant_id", "=", merchantId)
    // A voucher made on the spot for one promo is part of that promo, not a saved programme (ADR-069).
    .where("p.is_one_off", "=", false)
    .orderBy("p.is_active", "desc")
    .orderBy("p.created_at", "desc")
    .execute();
  return rows
    .filter((row) => programInScope({ storeIds: row.store_ids }, scope))
    .map((row) => ({
    ...toProgram(row),
    issued: toInt(row.issued),
    used: toInt(row.used),
    discountTotal: toInt(row.discount_total),
  }));
}

export async function getVoucherProgram(db: CrmConn, merchantId: string, programId: string): Promise<VoucherProgram | null> {
  const row = await db
    .selectFrom("crm_voucher_programs")
    .selectAll()
    .where("merchant_id", "=", merchantId)
    .where("id", "=", programId)
    .executeTakeFirst();
  return row ? toProgram(row) : null;
}

/** Ids a voucher programme may name, from the merchant's menu and stores. */
export interface KnownVoucherIds {
  storeIds: ReadonlySet<string>;
  dishIds: ReadonlySet<string>;
}

export async function saveVoucherProgram(
  db: CrmConn,
  merchantId: string,
  id: string | null,
  input: VoucherProgramInput,
  known?: KnownVoucherIds,
  /** Made on the spot for one promo; hidden from the saved list (ADR-069). New rows only. */
  oneOff = false,
): Promise<string> {
  validateVoucherProgram(input);
  if (known) {
    checkKnownIds(input.storeIds, known.storeIds, "Cabang yang dipilih tidak ditemukan. Muat ulang halaman.");
    if (input.discountType === "free_dish") checkKnownIds(input.freeDishId ? [input.freeDishId] : [], known.dishIds, "Menu gratis tidak ditemukan.");
  }
  const values = {
    name: input.name.trim(),
    discount_type: input.discountType,
    value: input.discountType === "free_dish" ? 0 : input.value,
    max_discount: input.discountType === "percent" ? input.maxDiscount : null,
    min_spend: input.minSpend,
    free_dish_id: input.discountType === "free_dish" ? input.freeDishId : null,
    store_ids: input.storeIds && input.storeIds.length > 0 ? input.storeIds : null,
    channels: input.channels && input.channels.length > 0 ? input.channels : null,
    shared_code: input.sharedCode,
    valid_days: input.validDays,
    starts_at: input.startsAt,
    ends_at: input.endsAt,
    usage_limit: input.usageLimit,
    per_customer_limit: input.perCustomerLimit,
    points_cost: input.pointsCost,
    min_tier_rank: input.minTierRank,
    is_active: input.isActive,
    updated_at: new Date(),
  };
  try {
    if (id) {
      const result = await db
        .updateTable("crm_voucher_programs")
        .set(values)
        .where("merchant_id", "=", merchantId)
        .where("id", "=", id)
        .executeTakeFirst();
      if (Number(result.numUpdatedRows) === 0) throw new CrmError("Voucher tidak ditemukan.", "not_found");
      return id;
    }
    const row = await db
      .insertInto("crm_voucher_programs")
      .values({ ...values, merchant_id: merchantId, is_one_off: oneOff })
      .returning("id")
      .executeTakeFirstOrThrow();
    return row.id;
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "23505") {
      throw new CrmError("Kode voucher ini sudah dipakai voucher lain.");
    }
    throw error;
  }
}

const CODE_ALPHABET = "ABCDEFGHJKMNPQRSTUVWXYZ23456789";

/** A code that is easy to read aloud at a counter: no 0/O or 1/I/L. */
export function generateVoucherCode(length = 8): string {
  let code = "";
  for (let i = 0; i < length; i++) code += CODE_ALPHABET[randomInt(CODE_ALPHABET.length)];
  return `${code.slice(0, 4)}-${code.slice(4)}`;
}

export async function issueVoucher(
  trx: CrmTx,
  input: {
    merchantId: string;
    programId: string;
    customerId: string;
    reason: VoucherReason;
    now: Date;
    issuedBy?: string | null;
    /** The order a prize voucher was won with; at most one campaign voucher per order (migration 0039). */
    sourceOrderId?: string | null;
  },
): Promise<{ id: string; code: string; expiresAt: Date }> {
  const program = await getVoucherProgram(trx, input.merchantId, input.programId);
  if (!program) throw new CrmError("Voucher tidak ditemukan.", "not_found");
  if (!program.isActive) throw new CrmError(`Voucher "${program.name}" sedang tidak aktif.`, "program_inactive");
  let expiresAt = new Date(input.now.getTime() + program.validDays * 86_400_000);
  if (program.endsAt && program.endsAt < expiresAt) expiresAt = program.endsAt;
  if (expiresAt <= input.now) throw new CrmError(`Voucher "${program.name}" sudah berakhir.`, "program_ended");
  // The foreign key would refuse another merchant's customer too, but as a database error.
  const customer = await trx
    .selectFrom("crm_customers")
    .select("status")
    .where("merchant_id", "=", input.merchantId)
    .where("id", "=", input.customerId)
    .executeTakeFirst();
  if (!customer || customer.status !== "active") throw new CrmError("Pelanggan tidak ditemukan.", "not_found");
  for (let attempt = 0; attempt < 5; attempt++) {
    const code = generateVoucherCode();
    const row = await trx
      .insertInto("crm_vouchers")
      .values({
        merchant_id: input.merchantId,
        program_id: input.programId,
        customer_id: input.customerId,
        code,
        reason: input.reason,
        issued_at: input.now,
        expires_at: expiresAt,
        issued_by: input.issuedBy ?? null,
        source_order_id: input.sourceOrderId ?? null,
      })
      .onConflict((oc) => oc.columns(["merchant_id", "code"]).doNothing())
      .returning("id")
      .executeTakeFirst();
    if (row) return { id: row.id, code, expiresAt };
  }
  throw new Error("Could not generate a unique voucher code.");
}

/**
 * Trades points for a reward voucher from the catalogue. Spending points needs a verified phone or
 * email when the programme asks for it, as at checkout (`holdPointsForOrder`).
 *
 * With `storeId` (a guest in Servana Order), a reward valid only at other stores is refused. With an
 * `idempotencyKey` (one per tap, made by the browser), a repeat returns the voucher the first request
 * bought instead of spending the points again; the customer row lock makes two racing taps wait.
 */
export async function redeemReward(
  db: CrmConn,
  input: { merchantId: string; customerId: string; programId: string; storeId?: string | null; idempotencyKey?: string | null; now?: Date },
): Promise<{ voucherId: string; code: string; pointsSpent: number; expiresAt: Date; duplicate: boolean }> {
  const now = input.now ?? new Date();
  return inTransaction(db, async (trx) => {
    const loyalty = await ensureProgram(trx, input.merchantId);
    if (!loyalty.isActive) throw new CrmError("Program poin sedang tidak aktif.", "program_inactive");
    // Stamps buy nothing from the catalogue; a full card issues its own voucher (ADR-075).
    if (loyalty.mode === "stamps") throw new CrmError("Program ini memakai kartu stempel.", "stamp_mode");
    const program = await getVoucherProgram(trx, input.merchantId, input.programId);
    if (!program || !program.pointsCost) throw new CrmError("Hadiah tidak ditemukan.", "not_found");
    const customer = await trx
      .selectFrom("crm_customers as c")
      .leftJoin("crm_tiers as t", "t.id", "c.tier_id")
      .select(["c.status", "t.rank"])
      .where("c.merchant_id", "=", input.merchantId)
      .where("c.id", "=", input.customerId)
      .forUpdate("c")
      .executeTakeFirst();
    if (!customer || customer.status !== "active") throw new CrmError("Pelanggan tidak ditemukan.", "not_found");
    const requestKey = input.idempotencyKey ? `reward-request:${input.customerId}:${input.idempotencyKey}` : null;
    if (requestKey) {
      const earlier = await trx
        .selectFrom("crm_point_transactions")
        .select(["reference", "points"])
        .where("merchant_id", "=", input.merchantId)
        .where("customer_id", "=", input.customerId)
        .where("idempotency_key", "=", requestKey)
        .executeTakeFirst();
      const bought = earlier?.reference
        ? await trx
            .selectFrom("crm_vouchers")
            .select(["id", "code", "expires_at"])
            .where("merchant_id", "=", input.merchantId)
            .where("customer_id", "=", input.customerId)
            .where(sql<string>`id::text`, "=", earlier.reference)
            .executeTakeFirst()
        : undefined;
      if (earlier && bought) return { voucherId: bought.id, code: bought.code, pointsSpent: -earlier.points, expiresAt: bought.expires_at, duplicate: true };
    }
    if (loyalty.redeemRequiresVerified && !(await isVerified(trx, input.merchantId, input.customerId))) {
      throw new CrmError("Verifikasi nomor HP dulu (kode WhatsApp atau QR Poin saya) untuk menukar poin.", "verification_required");
    }
    if ((customer.rank ?? 0) < program.minTierRank) throw new CrmError("Hadiah ini untuk level yang lebih tinggi.", "tier_too_low");
    if (input.storeId && program.storeIds && !program.storeIds.includes(input.storeId)) {
      throw new CrmError("Hadiah ini tidak berlaku di cabang ini.", "store");
    }
    if (program.startsAt && program.startsAt > now) throw new CrmError("Hadiah ini belum bisa ditukar.", "not_started");
    const voucher = await issueVoucher(trx, { ...input, reason: "reward", now });
    await debitPoints(trx, {
      merchantId: input.merchantId,
      customerId: input.customerId,
      kind: "redeem",
      points: program.pointsCost,
      idempotencyKey: requestKey ?? `reward:${voucher.id}`,
      reference: voucher.id,
      note: `Ditukar dengan ${program.name}`,
      now,
    });
    return { voucherId: voucher.id, code: voucher.code, pointsSpent: program.pointsCost, expiresAt: voucher.expiresAt, duplicate: false };
  });
}

export interface VoucherContext {
  merchantId: string;
  code: string;
  customerId: string | null;
  customerTierRank?: number | null;
  storeId: string;
  channel: string;
  /** The cart before any discount: what the minimum spend is checked against. */
  subtotal: number;
  /**
   * What the voucher may take off from, when less than the subtotal: in Servana Order, what the dish
   * promos left (ADR-044). Defaults to the subtotal.
   */
  discountBase?: number;
  lines: CartLine[];
  /** Price of the free dish for a free-dish voucher, from the menu at this store. */
  dishPrice?: (dishId: string) => number | null;
  now?: Date;
  /** An order whose own hold should not count against the limits (re-checking at payment). */
  orderId?: string | null;
  /**
   * The most the order carrying the discount can take, when the voucher is worked out on more than that
   * order: a table bill's voucher sits on one of its orders (#611).
   */
  discountCap?: number;
}

export type VoucherCheck =
  | { ok: true; programId: string; voucherId: string | null; discount: number; name: string }
  | { ok: false; reason: string; code: string };

export function computeDiscount(
  program: Pick<VoucherProgram, "discountType" | "value" | "maxDiscount" | "freeDishId">,
  subtotal: number,
  lines: CartLine[],
  dishPrice?: (dishId: string) => number | null,
): number | null {
  if (program.discountType === "percent") {
    const raw = Math.floor((subtotal * program.value) / 100);
    return Math.min(raw, program.maxDiscount ?? raw, subtotal);
  }
  if (program.discountType === "amount") return Math.min(program.value, subtotal);
  const line = lines.find((l) => l.dishId === program.freeDishId);
  if (!line) return null;
  const unit = dishPrice?.(line.dishId) ?? Math.floor(line.lineTotal / Math.max(line.qty, 1));
  return Math.min(unit, subtotal);
}

/** What a guest reads when their personal voucher is held by another order still waiting for payment (#145). */
export const VOUCHER_HELD_MESSAGE = "Voucher ini sedang dipakai di pesanan lain yang belum dibayar.";

/**
 * A redemption that still holds its voucher: the predicate of crm_voucher_redemptions_voucher_uq
 * (db/migrations/0020_crm.sql:315). checkVoucher refuses a personal voucher another order holds by this
 * predicate, and tests/crm-core.test.ts asserts the index is built from it, so the check and the index
 * cannot drift apart without a failing test (reviews of #271 and #283).
 */
export const LIVE_REDEMPTION = { column: "status", op: "<>", value: "released" } as const;

/** Checks a code against a cart. Never changes anything. */
export async function checkVoucher(db: CrmConn, ctx: VoucherContext): Promise<VoucherCheck> {
  const now = ctx.now ?? new Date();
  const code = ctx.code.trim().toUpperCase();
  if (!code) return { ok: false, reason: "Masukkan kode voucher.", code: "empty" };

  const personal = await db
    .selectFrom("crm_vouchers")
    .selectAll()
    .where("merchant_id", "=", ctx.merchantId)
    .where("code", "=", code)
    .executeTakeFirst();
  let program: VoucherProgram | null;
  if (personal) {
    if (!ctx.customerId || personal.customer_id !== ctx.customerId) {
      return { ok: false, reason: "Voucher ini milik akun lain. Masuk dengan nomor HP pemilik voucher.", code: "not_owner" };
    }
    if (personal.status === "used") return { ok: false, reason: "Voucher ini sudah dipakai.", code: "used" };
    if (personal.status !== "active" || personal.expires_at <= now) return { ok: false, reason: "Voucher ini sudah tidak berlaku.", code: "expired" };
    // A hold writes only a redemption row; the voucher stays active until the payment commits it. Any
    // live redemption means another order has it, so this order cannot take it (#145).
    const live = await db
      .selectFrom("crm_voucher_redemptions")
      .select("id")
      .where("merchant_id", "=", ctx.merchantId)
      .where("voucher_id", "=", personal.id)
      .where(LIVE_REDEMPTION.column, LIVE_REDEMPTION.op, LIVE_REDEMPTION.value)
      .$if(Boolean(ctx.orderId), (q) => q.where("source_order_id", "<>", ctx.orderId!))
      .executeTakeFirst();
    if (live) return { ok: false, reason: VOUCHER_HELD_MESSAGE, code: "held" };
    program = await getVoucherProgram(db, ctx.merchantId, personal.program_id);
  } else {
    const row = await db
      .selectFrom("crm_voucher_programs")
      .selectAll()
      .where("merchant_id", "=", ctx.merchantId)
      .where("shared_code", "=", code)
      .executeTakeFirst();
    program = row ? toProgram(row) : null;
    if (!program) return { ok: false, reason: "Kode voucher tidak ditemukan.", code: "not_found" };
  }
  if (!program || !program.isActive) return { ok: false, reason: "Voucher ini sedang tidak aktif.", code: "inactive" };
  if (program.startsAt && program.startsAt > now) return { ok: false, reason: "Voucher ini belum bisa dipakai.", code: "not_started" };
  if (program.endsAt && program.endsAt <= now) return { ok: false, reason: "Voucher ini sudah berakhir.", code: "ended" };
  if (program.storeIds && !program.storeIds.includes(ctx.storeId)) {
    return { ok: false, reason: "Voucher ini tidak berlaku di cabang ini.", code: "store" };
  }
  if (program.channels && !program.channels.includes(ctx.channel)) {
    return { ok: false, reason: "Voucher ini tidak berlaku untuk jenis pesanan ini.", code: "channel" };
  }
  if (program.minTierRank > 0 && (ctx.customerTierRank ?? 0) < program.minTierRank) {
    return { ok: false, reason: "Voucher ini khusus level pelanggan yang lebih tinggi.", code: "tier" };
  }
  if (ctx.subtotal < program.minSpend) {
    return {
      ok: false,
      reason: `Minimal belanja Rp${program.minSpend.toLocaleString("id-ID")} untuk voucher ini.`,
      code: "min_spend",
    };
  }
  if (program.usageLimit !== null) {
    const used = await db
      .selectFrom("crm_voucher_redemptions")
      .select((eb) => eb.fn.countAll<string>().as("count"))
      .where("program_id", "=", program.id)
      .where("status", "<>", "released")
      .$if(Boolean(ctx.orderId), (q) => q.where("source_order_id", "<>", ctx.orderId!))
      .executeTakeFirstOrThrow();
    if (toInt(used.count) >= program.usageLimit) return { ok: false, reason: "Kuota voucher ini sudah habis.", code: "quota" };
  }
  if (!personal && program.sharedCode) {
    // A shared code is limited per customer, so the guest must be known.
    if (ctx.customerId) {
      const mine = await db
        .selectFrom("crm_voucher_redemptions")
        .select((eb) => eb.fn.countAll<string>().as("count"))
        .where("program_id", "=", program.id)
        .where("customer_id", "=", ctx.customerId)
        .where("status", "<>", "released")
        .$if(Boolean(ctx.orderId), (q) => q.where("source_order_id", "<>", ctx.orderId!))
        .executeTakeFirstOrThrow();
      if (toInt(mine.count) >= program.perCustomerLimit) {
        return { ok: false, reason: "Anda sudah memakai voucher ini.", code: "per_customer" };
      }
    } else {
      return { ok: false, reason: "Isi nomor HP dulu untuk memakai voucher ini.", code: "identify" };
    }
  }
  const computed = computeDiscount(program, Math.min(ctx.discountBase ?? ctx.subtotal, ctx.subtotal), ctx.lines, ctx.dishPrice);
  const discount = computed === null || ctx.discountCap === undefined ? computed : Math.min(computed, ctx.discountCap);
  if (discount === null) {
    return { ok: false, reason: "Tambahkan menu yang digratiskan ke keranjang untuk memakai voucher ini.", code: "free_dish_missing" };
  }
  if (discount <= 0) return { ok: false, reason: "Voucher ini tidak memberi potongan untuk keranjang ini.", code: "zero" };
  return { ok: true, programId: program.id, voucherId: personal?.id ?? null, discount, name: program.name };
}

/**
 * Checks the code again and holds it for one order. Only one voucher of a programme per order;
 * holding again replaces the earlier hold.
 *
 * The hold lasts until `holdUntil`: for an order paid online first, its payment's time plus a margin
 * (ADR-062), and each payment opened later moves it (`holdOrderVouchersUntil`). The payment ending,
 * paid or not, settles it first; `holdUntil` is only the backstop for a payment nobody ends. `null` is
 * no backstop, for an order whose voucher is committed in the same transaction (pay at counter, open
 * bill). There is no default: a hold never runs on a timer of its own, apart from its order (#387).
 *
 * The programme row is locked before the quota is counted. A lock on the code alone is not enough:
 * each personal voucher has its own code, so two guests with different codes of one programme could
 * both count the quota before either hold is written and go over `usage_limit` together.
 */
export async function holdVoucherForOrder(
  db: CrmConn,
  ctx: VoucherContext & { orderId: string; holdUntil: Date | null },
): Promise<VoucherCheck & { redemptionId?: string }> {
  const now = ctx.now ?? new Date();
  const code = ctx.code.trim().toUpperCase();
  return inTransaction(db, async (trx) => {
    await sql`SELECT pg_advisory_xact_lock(hashtextextended(${`crm:voucher:${ctx.merchantId}:${code}`}, 0))`.execute(trx);
    const personal = await trx
      .selectFrom("crm_vouchers")
      .select("program_id")
      .where("merchant_id", "=", ctx.merchantId)
      .where("code", "=", code)
      .executeTakeFirst();
    await trx
      .selectFrom("crm_voucher_programs")
      .select("id")
      .where("merchant_id", "=", ctx.merchantId)
      .$if(Boolean(personal), (q) => q.where("id", "=", personal!.program_id))
      .$if(!personal, (q) => q.where("shared_code", "=", code))
      .forUpdate()
      .execute();
    await trx
      .updateTable("crm_voucher_redemptions")
      .set({ status: "released", hold_expires_at: null })
      .where("merchant_id", "=", ctx.merchantId)
      .where("source_order_id", "=", ctx.orderId)
      .where("status", "=", "held")
      .execute();
    const check = await checkVoucher(trx, { ...ctx, now });
    if (!check.ok) return check;
    const row = await trx
      .insertInto("crm_voucher_redemptions")
      .values({
        merchant_id: ctx.merchantId,
        program_id: check.programId,
        voucher_id: check.voucherId,
        customer_id: ctx.customerId,
        source_order_id: ctx.orderId,
        discount_amount: check.discount,
        status: "held",
        hold_expires_at: ctx.holdUntil,
        created_at: now,
      })
      .returning("id")
      .executeTakeFirstOrThrow();
    return { ...check, redemptionId: row.id };
  });
}

/**
 * Keeps an order's open voucher holds until `until`, when a payment for it opens (ADR-062). Never
 * shortens one: a hold runs to the latest payment's time.
 */
export async function holdOrderVouchersUntil(trx: CrmTx, merchantId: string, orderId: string, until: Date): Promise<number> {
  const result = await trx
    .updateTable("crm_voucher_redemptions")
    .set({ hold_expires_at: until })
    .where("merchant_id", "=", merchantId)
    .where("source_order_id", "=", orderId)
    .where("status", "=", "held")
    .where((eb) => eb.or([eb("hold_expires_at", "is", null), eb("hold_expires_at", "<", until)]))
    .executeTakeFirst();
  return Number(result.numUpdatedRows);
}

/** Makes an order's voucher holds final (paid) or gives them up (expired, cancelled). */
export async function settleVoucherHolds(trx: CrmTx, merchantId: string, orderId: string, outcome: "commit" | "release", now: Date) {
  const held = await trx
    .selectFrom("crm_voucher_redemptions")
    .select(["id", "voucher_id"])
    .where("merchant_id", "=", merchantId)
    .where("source_order_id", "=", orderId)
    .where("status", "=", "held")
    .execute();
  for (const redemption of held) {
    // Each update checks the status again: the payment path may have settled the hold since it was read.
    if (outcome === "commit") {
      const committed = await trx
        .updateTable("crm_voucher_redemptions")
        .set({ status: "committed", committed_at: now, hold_expires_at: null })
        .where("id", "=", redemption.id)
        .where("status", "=", "held")
        .executeTakeFirst();
      if (Number(committed.numUpdatedRows) > 0 && redemption.voucher_id) {
        await trx
          .updateTable("crm_vouchers")
          .set({ status: "used", used_at: now })
          .where("id", "=", redemption.voucher_id)
          .where("status", "=", "active")
          .execute();
      }
    } else {
      await trx
        .updateTable("crm_voucher_redemptions")
        .set({ status: "released", hold_expires_at: null })
        .where("id", "=", redemption.id)
        .where("status", "=", "held")
        .execute();
    }
  }
  return held.length;
}

/**
 * Makes an order's vouchers final when its payment is final (ADR-035). Besides the holds still open,
 * a redemption the order was priced with (`pricedWith`, from its discounts) that was released since is
 * committed again: its hold lapsed, or its payment expired and then settled late, and either way the
 * guest paid the discounted total. It stays released when the same voucher, or the same programme on
 * this order, has been redeemed again since; those are returned as `conflicts` to report. A personal
 * voucher another order has taken is also returned in `doubleUsed` (its redemption ids): the guest
 * paid with its discount, so the discount was given twice (#145, ADR-062).
 *
 * The programme rows are locked first, as holdVoucherForOrder does, so a new hold cannot take the
 * voucher between the check and the commit. A usage limit reached meanwhile does not stop it: the
 * discount was already given.
 */
export async function commitOrderVouchers(
  trx: CrmTx,
  merchantId: string,
  orderId: string,
  pricedWith: readonly string[],
  now: Date,
): Promise<{ committed: number; conflicts: number; doubleUsed: string[] }> {
  const rows = await trx
    .selectFrom("crm_voucher_redemptions")
    .select(["id", "program_id", "voucher_id", "status"])
    .where("merchant_id", "=", merchantId)
    .where("source_order_id", "=", orderId)
    .where((eb) =>
      eb.or([eb("status", "=", "held"), ...(pricedWith.length ? [eb.and([eb("status", "=", "released"), eb("id", "in", [...pricedWith])])] : [])]),
    )
    .execute();
  if (!rows.length) return { committed: 0, conflicts: 0, doubleUsed: [] };
  await trx
    .selectFrom("crm_voucher_programs")
    .select("id")
    .where("merchant_id", "=", merchantId)
    .where("id", "in", [...new Set(rows.map((row) => row.program_id))])
    .orderBy("id")
    .forUpdate()
    .execute();
  let committed = 0;
  let conflicts = 0;
  const doubleUsed: string[] = [];
  for (const row of rows) {
    if (row.status === "released") {
      const taken = await trx
        .selectFrom("crm_voucher_redemptions")
        .select(["id", "voucher_id", "source_order_id"])
        .where("merchant_id", "=", merchantId)
        .where("status", "<>", "released")
        .where("id", "<>", row.id)
        .where((eb) =>
          eb.or([
            eb.and([eb("program_id", "=", row.program_id), eb("source_order_id", "=", orderId)]),
            ...(row.voucher_id ? [eb("voucher_id", "=", row.voucher_id)] : []),
          ]),
        )
        .executeTakeFirst();
      if (taken) {
        conflicts += 1;
        if (row.voucher_id && taken.voucher_id === row.voucher_id && taken.source_order_id !== orderId) doubleUsed.push(row.id);
        continue;
      }
    }
    const updated = await trx
      .updateTable("crm_voucher_redemptions")
      .set({ status: "committed", committed_at: now, hold_expires_at: null })
      .where("id", "=", row.id)
      .where("status", "=", row.status)
      .executeTakeFirst();
    if (Number(updated.numUpdatedRows) === 0) continue;
    committed += 1;
    if (row.voucher_id) {
      await trx
        .updateTable("crm_vouchers")
        .set({ status: "used", used_at: now })
        .where("id", "=", row.voucher_id)
        .where("status", "=", "active")
        .execute();
    }
  }
  return { committed, conflicts, doubleUsed };
}

/** After a paid order is cancelled or fully refunded, its vouchers can be used again if still valid. */
export async function restoreOrderVouchers(trx: CrmTx, merchantId: string, orderId: string, now: Date) {
  const committed = await trx
    .selectFrom("crm_voucher_redemptions")
    .select(["id", "voucher_id"])
    .where("merchant_id", "=", merchantId)
    .where("source_order_id", "=", orderId)
    .where("status", "=", "committed")
    .execute();
  for (const redemption of committed) {
    await trx
      .updateTable("crm_voucher_redemptions")
      .set({ status: "released", committed_at: null })
      .where("id", "=", redemption.id)
      .execute();
    if (redemption.voucher_id) {
      await trx
        .updateTable("crm_vouchers")
        .set({ status: sql`CASE WHEN expires_at > ${now} THEN 'active' ELSE 'expired' END`, used_at: null })
        .where("id", "=", redemption.voucher_id)
        .where("status", "=", "used")
        .execute();
    }
  }
}

export async function releaseExpiredVoucherHolds(db: CrmConn, now: Date): Promise<number> {
  const result = await db
    .updateTable("crm_voucher_redemptions")
    .set({ status: "released", hold_expires_at: null })
    .where("status", "=", "held")
    .where("hold_expires_at", "<", now)
    .executeTakeFirst();
  return Number(result.numUpdatedRows);
}

export async function expireVouchers(db: CrmConn, now: Date): Promise<number> {
  const result = await db
    .updateTable("crm_vouchers")
    .set({ status: "expired" })
    .where("status", "=", "active")
    .where("expires_at", "<=", now)
    .executeTakeFirst();
  return Number(result.numUpdatedRows);
}

export async function listCustomerVouchers(db: CrmConn, merchantId: string, customerId: string) {
  const rows = await db
    .selectFrom("crm_vouchers as v")
    .innerJoin("crm_voucher_programs as p", "p.id", "v.program_id")
    .select(["v.id", "v.code", "v.status", "v.reason", "v.issued_at", "v.expires_at", "v.used_at", "p.name", "p.discount_type", "p.value"])
    .where("v.merchant_id", "=", merchantId)
    .where("v.customer_id", "=", customerId)
    .orderBy(sql`v.status = 'active'`, "desc")
    .orderBy("v.issued_at", "desc")
    .limit(50)
    .execute();
  return rows.map((row) => ({
    id: row.id,
    code: row.code,
    status: row.status,
    reason: row.reason,
    issuedAt: row.issued_at,
    expiresAt: row.expires_at,
    usedAt: row.used_at,
    name: row.name,
    discountType: row.discount_type as DiscountType,
    value: toInt(row.value),
  }));
}

/** Voids an active personal voucher. With a scope, only one held by a customer of those stores. */
export async function voidVoucher(db: CrmConn, merchantId: string, voucherId: string, scope: StoreScope = null): Promise<void> {
  if (scope) {
    const voucher = await db.selectFrom("crm_vouchers").select("customer_id").where("merchant_id", "=", merchantId).where("id", "=", voucherId).executeTakeFirst();
    if (!voucher) throw new CrmError("Voucher ini sudah tidak aktif.");
    await assertCustomerInScope(db, merchantId, voucher.customer_id, scope);
  }
  const result = await db
    .updateTable("crm_vouchers")
    .set({ status: "void" })
    .where("merchant_id", "=", merchantId)
    .where("id", "=", voucherId)
    .where("status", "=", "active")
    .executeTakeFirst();
  if (Number(result.numUpdatedRows) === 0) throw new CrmError("Voucher ini sudah tidak aktif.");
}
