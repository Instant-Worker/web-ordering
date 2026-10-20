import { sql } from "kysely";
import { addMonths } from "./dates";
import { inTransaction, toInt, type CrmConn, type CrmTx } from "./db";
import { debitPoints, expireCustomerLots } from "./points";
import { CrmError } from "./errors";

/** How the programme rewards visits (ADR-075): points from the amount spent, or one stamp per order. */
export const LOYALTY_MODES = ["points", "stamps"] as const;
export type LoyaltyMode = (typeof LOYALTY_MODES)[number];

/**
 * Business types (onboarding "Ceritakan usaha") whose new programme starts as a stamp card (PM CRM,
 * #405). Read only when the programme row is first created; an existing row never changes mode.
 */
export const STAMP_BUSINESS_TYPES: readonly string[] = ["cafe", "drinks", "bakery"];

export function defaultModeFor(businessType: string | null | undefined): LoyaltyMode {
  return businessType && STAMP_BUSINESS_TYPES.includes(businessType) ? "stamps" : "points";
}

export const STAMPS_PER_CARD_MIN = 3;
export const STAMPS_PER_CARD_MAX = 20;
export const STAMP_MIN_SPEND_MAX = 10_000_000;

/** Shown when the mode cannot change any more (decision 2 of #405). */
export const PROGRAM_MODE_LOCKED =
  "Mode tidak bisa diganti karena sudah ada pelanggan yang memegang poin atau stempel. Hubungi dukungan Servana.";
/** The ledger note on the points a switch before the first save takes back (PM CRM's condition on #405). */
export const PROGRAM_SWITCHED_NOTE = "Program diganti sebelum dimulai";

export interface Program {
  merchantId: string;
  isActive: boolean;
  spendPerPoint: number;
  pointValue: number;
  pointsExpiryMonths: number;
  minRedeemPoints: number;
  maxRedeemPercent: number;
  redeemRequiresVerified: boolean;
  tierWindowMonths: number;
  mode: LoyaltyMode;
  /** Stamp mode: the counted spend an order needs for its one stamp, in rupiah. */
  stampMinSpend: number;
  stampsPerCard: number;
  /** Stamp mode: the hidden free-item voucher programme a full card issues. */
  stampRewardProgramId: string | null;
}

export interface Tier {
  id: string;
  name: string;
  rank: number;
  minSpend: number;
  earnMultiplier: number;
  benefits: string | null;
  color: string;
}

export const DEFAULT_TIERS: readonly Omit<Tier, "id">[] = [
  { name: "Member", rank: 0, minSpend: 0, earnMultiplier: 1, benefits: null, color: "#8a8f98" },
  { name: "Silver", rank: 1, minSpend: 1_000_000, earnMultiplier: 1.25, benefits: null, color: "#6f7f94" },
  { name: "Gold", rank: 2, minSpend: 3_000_000, earnMultiplier: 1.5, benefits: null, color: "#b8860b" },
];

type ProgramRow = {
  merchant_id: string;
  is_active: boolean;
  spend_per_point: string | number;
  point_value: string | number;
  points_expiry_months: number;
  min_redeem_points: number;
  max_redeem_percent: number;
  redeem_requires_verified: boolean;
  tier_window_months: number;
  mode: string;
  stamp_min_spend: string | number;
  stamps_per_card: number;
  stamp_reward_program_id: string | null;
};

const isMode = (value: unknown): value is LoyaltyMode => (LOYALTY_MODES as readonly unknown[]).includes(value);

function toProgram(row: ProgramRow): Program {
  return {
    merchantId: row.merchant_id,
    isActive: row.is_active,
    spendPerPoint: toInt(row.spend_per_point),
    pointValue: toInt(row.point_value),
    pointsExpiryMonths: row.points_expiry_months,
    minRedeemPoints: row.min_redeem_points,
    maxRedeemPercent: row.max_redeem_percent,
    redeemRequiresVerified: row.redeem_requires_verified,
    tierWindowMonths: row.tier_window_months,
    mode: isMode(row.mode) ? row.mode : "points",
    stampMinSpend: toInt(row.stamp_min_spend),
    stampsPerCard: row.stamps_per_card,
    stampRewardProgramId: row.stamp_reward_program_id,
  };
}

/** The programme the table's column defaults create (db/migrations/0020_crm.sql); a test keeps the two equal. */
export const DEFAULT_PROGRAM: Readonly<Omit<Program, "merchantId">> = {
  isActive: true,
  spendPerPoint: 10_000,
  pointValue: 100,
  pointsExpiryMonths: 12,
  minRedeemPoints: 100,
  maxRedeemPercent: 50,
  redeemRequiresVerified: true,
  tierWindowMonths: 12,
  mode: "points",
  stampMinSpend: 15_000,
  stampsPerCard: 9,
  stampRewardProgramId: null,
};

/**
 * The programme the merchant saved in Studio, or null when it never did. CRM creates the row with
 * defaults by itself (`ensureProgram`), so only `saved_at` shows the merchant set points up. Guest
 * pages offer points only for a saved, active programme (ADR-035).
 */
export async function readSavedProgram(db: CrmConn, merchantId: string): Promise<Program | null> {
  const row = await db.selectFrom("crm_programs").selectAll().where("merchant_id", "=", merchantId).where("saved_at", "is not", null).executeTakeFirst();
  return row ? toProgram(row) : null;
}

/** The merchant's programme, or null before CRM first needed one. Never writes, so pages can read it. */
export async function readProgram(db: CrmConn, merchantId: string): Promise<Program | null> {
  const row = await db.selectFrom("crm_programs").selectAll().where("merchant_id", "=", merchantId).executeTakeFirst();
  return row ? toProgram(row) : null;
}

/** The column defaults under the name guest ordering uses (ADR-035); the same object as DEFAULT_PROGRAM. */
export const PROGRAM_DEFAULTS = DEFAULT_PROGRAM;

/**
 * The merchant's programme, created with defaults and three tiers the first time CRM needs it, so a
 * new merchant's first order already earns points. `defaults.mode` is used only when this call creates
 * the row (crm-bridge `ensureMerchantProgram` passes the business type's mode); an existing row keeps
 * its mode.
 */
export async function ensureProgram(db: CrmConn, merchantId: string, defaults: { mode?: LoyaltyMode } = {}): Promise<Program> {
  return inTransaction(db, async (trx) => {
    const existing = await trx.selectFrom("crm_programs").selectAll().where("merchant_id", "=", merchantId).executeTakeFirst();
    if (existing) return toProgram(existing);
    const inserted = await trx
      .insertInto("crm_programs")
      .values({ merchant_id: merchantId, ...(defaults.mode ? { mode: defaults.mode } : {}) })
      .onConflict((oc) => oc.column("merchant_id").doNothing())
      .returningAll()
      .executeTakeFirst();
    if (!inserted) {
      // Another request created it first.
      return toProgram(await trx.selectFrom("crm_programs").selectAll().where("merchant_id", "=", merchantId).executeTakeFirstOrThrow());
    }
    const hasTiers = await trx.selectFrom("crm_tiers").select("id").where("merchant_id", "=", merchantId).executeTakeFirst();
    if (!hasTiers) {
      await trx
        .insertInto("crm_tiers")
        .values(
          DEFAULT_TIERS.map((tier) => ({
            merchant_id: merchantId,
            name: tier.name,
            rank: tier.rank,
            min_spend: tier.minSpend,
            earn_multiplier: String(tier.earnMultiplier),
            color: tier.color,
          })),
        )
        .execute();
    }
    return toProgram(inserted);
  });
}

/**
 * "Batas promo" bounds (PM CRM on #511): a guest gets at most one promo a week, so the owner may
 * lengthen the cap but never shorten or switch it off. The birthday greeting is exempt (`skipPromoCap`).
 */
export const PROMO_CAP_MIN_DAYS = 7;
export const PROMO_CAP_MAX_DAYS = 90;

/**
 * The Batas promo the programme form shows. The column still allows 0–90 (migration 0078, and old
 * rows are never rewritten), but the form only accepts 7–90. A stored value outside that range would
 * fail the browser's own min/max check on a folded field, so "Simpan aturan" did nothing and said
 * nothing (QA re-smoke of #511, R2). The form shows the nearest allowed value instead and says so.
 */
export function promoCapForForm(stored: number): { days: number; storedOutside: boolean } {
  const days = Math.min(PROMO_CAP_MAX_DAYS, Math.max(PROMO_CAP_MIN_DAYS, Math.round(stored)));
  return { days, storedOutside: days !== stored };
}

export interface ProgramInput {
  isActive: boolean;
  spendPerPoint: number;
  pointValue: number;
  pointsExpiryMonths: number;
  minRedeemPoints: number;
  maxRedeemPercent: number;
  redeemRequiresVerified: boolean;
  tierWindowMonths: number;
  /** "Batas promo" (#400 unit 5): at most one promo per customer in this many days. Left as it is when absent. */
  promoCapDays?: number;
  /** Left as it is when absent. A change is refused while customers hold points (`saveProgram`). */
  mode?: LoyaltyMode;
  stampMinSpend?: number;
  stampsPerCard?: number;
  /** Stamp mode: the menu item a full card gives. Required the first time stamp mode is saved. */
  stampRewardDishId?: string | null;
}

/** What `saveProgram` checks a form's ids against, from the merchant's menu (via crm-bridge). */
export interface ProgramSaveContext {
  /** Dish id to name. */
  dishes?: ReadonlyMap<string, string>;
  now?: Date;
  /** The staff member saving, recorded on any points a switch takes back; null for a platform admin. */
  membershipId?: string | null;
}

export function validateProgram(input: ProgramInput): void {
  const whole = (value: number, min: number, max: number, label: string) => {
    if (!Number.isInteger(value) || value < min || value > max) {
      throw new CrmError(`${label} harus angka bulat antara ${min.toLocaleString("id-ID")} dan ${max.toLocaleString("id-ID")}.`);
    }
  };
  whole(input.spendPerPoint, 100, 10_000_000, "Belanja per poin");
  whole(input.pointValue, 0, 1_000_000, "Nilai 1 poin");
  whole(input.pointsExpiryMonths, 1, 60, "Masa berlaku poin (bulan)");
  whole(input.minRedeemPoints, 1, 1_000_000, "Minimal poin ditukar");
  whole(input.maxRedeemPercent, 1, 100, "Maksimal bayar dengan poin (%)");
  whole(input.tierWindowMonths, 1, 36, "Periode hitung level (bulan)");
  if (input.promoCapDays !== undefined) whole(input.promoCapDays, PROMO_CAP_MIN_DAYS, PROMO_CAP_MAX_DAYS, "Batas promo (hari)");
  if (input.mode !== undefined && !isMode(input.mode)) throw new CrmError("Mode program harus stempel atau poin.");
  if (input.stampsPerCard !== undefined) whole(input.stampsPerCard, STAMPS_PER_CARD_MIN, STAMPS_PER_CARD_MAX, "Stempel per kartu");
  if (input.stampMinSpend !== undefined) whole(input.stampMinSpend, 0, STAMP_MIN_SPEND_MAX, "Minimal belanja per stempel");
  if (input.pointValue > input.spendPerPoint) {
    throw new CrmError("Nilai 1 poin tidak boleh lebih besar dari belanja untuk mendapat 1 poin.");
  }
}

/**
 * Saves the programme from Studio. The mode can change only while no customer of the merchant holds
 * points or stamps, or has points held at checkout (ADR-075). One exception (decision 2 of #405): a
 * programme the owner never saved has been collecting hidden points by itself; when nobody ever
 * redeemed any, the switch takes them back with an `adjust` entry the customer's history shows.
 */
export async function saveProgram(db: CrmConn, merchantId: string, input: ProgramInput, context: ProgramSaveContext = {}): Promise<Program> {
  validateProgram(input);
  const now = context.now ?? new Date();
  return inTransaction(db, async (trx) => {
    await ensureProgram(trx, merchantId);
    // Two saves of one merchant wait for each other, so the lock check and the switch see the same ledger.
    const current = await trx.selectFrom("crm_programs").selectAll().where("merchant_id", "=", merchantId).forUpdate().executeTakeFirstOrThrow();
    const mode = input.mode ?? (isMode(current.mode) ? current.mode : "points");
    if (mode !== current.mode) await clearForModeSwitch(trx, merchantId, current.saved_at === null, now, context.membershipId ?? null);

    let rewardProgramId = current.stamp_reward_program_id;
    if (mode === "stamps") {
      rewardProgramId = await saveStampReward(trx, merchantId, rewardProgramId, input.stampRewardDishId ?? null, context.dishes, now);
    }
    const row = await trx
      .updateTable("crm_programs")
      .set({
        is_active: input.isActive,
        spend_per_point: input.spendPerPoint,
        point_value: input.pointValue,
        points_expiry_months: input.pointsExpiryMonths,
        min_redeem_points: input.minRedeemPoints,
        max_redeem_percent: input.maxRedeemPercent,
        redeem_requires_verified: input.redeemRequiresVerified,
        tier_window_months: input.tierWindowMonths,
        ...(input.promoCapDays !== undefined ? { promo_cap_days: input.promoCapDays } : {}),
        mode,
        ...(input.stampMinSpend !== undefined ? { stamp_min_spend: input.stampMinSpend } : {}),
        ...(input.stampsPerCard !== undefined ? { stamps_per_card: input.stampsPerCard } : {}),
        stamp_reward_program_id: rewardProgramId,
        updated_at: now,
        saved_at: now,
      })
      .where("merchant_id", "=", merchantId)
      .returningAll()
      .executeTakeFirstOrThrow();
    return toProgram(row);
  });
}

/**
 * Refuses a mode switch while any customer holds points or a hold, or zeroes the hidden points of a
 * never-saved programme when nobody redeemed (decision 2 of #405 and PM CRM's condition). Points and
 * stamps share one ledger, so a balance kept across the switch would change meaning.
 */
export async function clearForModeSwitch(trx: CrmTx, merchantId: string, neverSaved: boolean, now: Date, createdBy: string | null = null): Promise<void> {
  const holders = await trx
    .selectFrom("crm_customers")
    .select("id")
    .where("merchant_id", "=", merchantId)
    .where("points_balance", ">", "0")
    .orderBy("id")
    .forUpdate()
    .execute();
  const state = switchState(neverSaved, holders.length > 0, await switchBlockers(trx, merchantId));
  if (state === "free") return;
  if (state === "locked") throw new CrmError(PROGRAM_MODE_LOCKED, "mode_locked");
  for (const { id } of holders) {
    // Lots past their date still count in the balance until the nightly job closes them. Close them now,
    // so the balance is exactly 0 after the switch and no old point is drawn as a stamp (review 5592637619).
    await expireCustomerLots(trx, merchantId, id, now);
    const { points_balance } = await trx.selectFrom("crm_customers").select("points_balance").where("id", "=", id).executeTakeFirstOrThrow();
    const points = toInt(points_balance);
    if (points <= 0) continue;
    await debitPoints(trx, {
      merchantId,
      customerId: id,
      kind: "adjust",
      points,
      allowPartial: true,
      // One per switch: undoing a starter run can switch back later, under the programme row lock.
      idempotencyKey: `program-switch:${id}:${now.getTime()}`,
      note: PROGRAM_SWITCHED_NOTE,
      createdBy,
      now,
    });
  }
}

/** What a mode switch would do now: nothing to clear, take back hidden points, or be refused (ADR-075). */
export type ModeSwitchState = "free" | "zero" | "locked";

async function switchBlockers(db: CrmConn, merchantId: string): Promise<{ held: boolean; redeemed: boolean }> {
  const [held, redeemed] = await Promise.all([
    db.selectFrom("crm_point_transactions").select("id").where("merchant_id", "=", merchantId).where("status", "=", "held").executeTakeFirst(),
    db.selectFrom("crm_point_transactions").select("id").where("merchant_id", "=", merchantId).where("kind", "=", "redeem").executeTakeFirst(),
  ]);
  return { held: Boolean(held), redeemed: Boolean(redeemed) };
}

function switchState(neverSaved: boolean, anyBalance: boolean, blockers: { held: boolean; redeemed: boolean }): ModeSwitchState {
  if (!anyBalance && !blockers.held) return "free";
  return neverSaved && !blockers.held && !blockers.redeemed ? "zero" : "locked";
}

/** For Poin & hadiah: whether the mode radios can switch, and whether a switch clears hidden points. */
export async function modeSwitchState(db: CrmConn, merchantId: string): Promise<ModeSwitchState> {
  const [row, holder] = await Promise.all([
    db.selectFrom("crm_programs").select("saved_at").where("merchant_id", "=", merchantId).executeTakeFirst(),
    db.selectFrom("crm_customers").select("id").where("merchant_id", "=", merchantId).where("points_balance", ">", "0").executeTakeFirst(),
  ]);
  return switchState(!row?.saved_at, Boolean(holder), await switchBlockers(db, merchantId));
}

const STAMP_REWARD_NAME_MAX = 80;

/** Creates or updates the hidden free-item voucher programme a full stamp card issues. */
export async function saveStampReward(
  trx: CrmTx,
  merchantId: string,
  existingId: string | null,
  dishId: string | null,
  dishes: ReadonlyMap<string, string> | undefined,
  now: Date,
): Promise<string> {
  if (!dishId) {
    if (existingId) return existingId;
    throw new CrmError("Pilih menu hadiah untuk kartu stempel.");
  }
  if (dishes && !dishes.has(dishId)) throw new CrmError("Menu hadiah tidak ditemukan. Muat ulang halaman.");
  const name = `Hadiah kartu stempel: ${dishes?.get(dishId) ?? "menu gratis"}`.slice(0, STAMP_REWARD_NAME_MAX);
  const values = { name, discount_type: "free_dish", value: 0, free_dish_id: dishId, points_cost: null, is_active: true, updated_at: now };
  if (existingId) {
    const result = await trx
      .updateTable("crm_voucher_programs")
      .set(values)
      .where("merchant_id", "=", merchantId)
      .where("id", "=", existingId)
      .executeTakeFirst();
    if (Number(result.numUpdatedRows) > 0) return existingId;
  }
  const row = await trx
    .insertInto("crm_voucher_programs")
    .values({ ...values, merchant_id: merchantId, is_one_off: true })
    .returning("id")
    .executeTakeFirstOrThrow();
  return row.id;
}

export async function listTiers(db: CrmConn, merchantId: string): Promise<Tier[]> {
  const rows = await db
    .selectFrom("crm_tiers")
    .selectAll()
    .where("merchant_id", "=", merchantId)
    .orderBy("rank")
    .execute();
  return rows.map((row) => ({
    id: row.id,
    name: row.name,
    rank: row.rank,
    minSpend: toInt(row.min_spend),
    earnMultiplier: Number(row.earn_multiplier),
    benefits: row.benefits,
    color: row.color,
  }));
}

/**
 * Stamps for an order in stamp mode (ADR-075): one when its counted spend (completed, after refunds)
 * reaches the minimum, however large the order; none for an order that counts nothing.
 */
export function stampsForOrder(counted: number, minSpend: number): number {
  return counted > 0 && counted >= minSpend ? 1 : 0;
}

/**
 * The programme for an order being applied, read with a share lock so it waits for a Studio save that
 * is switching the mode (`saveProgram` holds the row for update) instead of earning in the old mode.
 */
export async function programForEarning(trx: CrmTx, merchantId: string): Promise<Program> {
  await ensureProgram(trx, merchantId);
  return toProgram(await trx.selectFrom("crm_programs").selectAll().where("merchant_id", "=", merchantId).forShare().executeTakeFirstOrThrow());
}

/** Points for a spend: whole points only, rounded down, so a refund can never leave a fraction. */
export function pointsForSpend(amount: number, spendPerPoint: number, multiplier = 1): number {
  if (amount <= 0 || spendPerPoint <= 0) return 0;
  // Integer arithmetic on the multiplier in hundredths avoids 0.1 + 0.2 style drift.
  const hundredths = Math.round(multiplier * 100);
  return Math.floor((amount * hundredths) / (spendPerPoint * 100));
}

/** The highest tier whose minimum spend is reached. Tiers must include rank 0. */
export function tierForSpend<T extends { rank: number; minSpend: number }>(tiers: readonly T[], spend: number): T | null {
  let best: T | null = null;
  for (const tier of tiers) {
    if (spend >= tier.minSpend && (!best || tier.rank > best.rank)) best = tier;
  }
  return best;
}

export interface TierInput {
  name: string;
  minSpend: number;
  earnMultiplier: number;
  benefits: string | null;
  color: string;
}

function validateTier(input: TierInput) {
  const name = input.name.trim();
  if (!name || name.length > 40) throw new CrmError("Nama level wajib diisi, maksimal 40 karakter.");
  if (!Number.isInteger(input.minSpend) || input.minSpend < 0) throw new CrmError("Minimal belanja harus angka bulat 0 atau lebih.");
  if (!(input.earnMultiplier >= 1 && input.earnMultiplier <= 10)) throw new CrmError("Poin berlipat harus antara ×1 dan ×10.");
  if (!/^#[0-9a-fA-F]{6}$/.test(input.color)) throw new CrmError("Warna level tidak valid.");
  if (input.benefits && input.benefits.length > 300) throw new CrmError("Keuntungan level maksimal 300 karakter.");
}

/**
 * Replaces the tier list. Tiers are ordered by minimum spend, the first must start at Rp0, and no
 * two share a minimum. Customers are then placed in the tier their spend now reaches.
 */
export async function saveTiers(db: CrmConn, merchantId: string, tiers: (TierInput & { id: string | null })[]): Promise<void> {
  if (tiers.length === 0 || tiers.length > 8) throw new CrmError("Buat 1 sampai 8 level.");
  tiers.forEach(validateTier);
  const sorted = [...tiers].sort((a, b) => a.minSpend - b.minSpend);
  if (sorted[0].minSpend !== 0) throw new CrmError("Level pertama harus mulai dari belanja Rp0.");
  for (let i = 1; i < sorted.length; i++) {
    if (sorted[i].minSpend === sorted[i - 1].minSpend) throw new CrmError("Dua level tidak boleh punya minimal belanja yang sama.");
    if (sorted[i].earnMultiplier < sorted[i - 1].earnMultiplier) {
      throw new CrmError("Poin berlipat di level yang lebih tinggi tidak boleh lebih kecil.");
    }
  }
  const names = new Set(sorted.map((tier) => tier.name.trim().toLowerCase()));
  if (names.size !== sorted.length) throw new CrmError("Nama level tidak boleh sama.");

  await inTransaction(db, async (trx) => {
    await ensureProgram(trx, merchantId);
    const existing = await trx.selectFrom("crm_tiers").select("id").where("merchant_id", "=", merchantId).execute();
    const existingIds = new Set(existing.map((row) => row.id));
    for (const tier of sorted) {
      if (tier.id && !existingIds.has(tier.id)) throw new CrmError("Level tidak ditemukan. Muat ulang halaman.");
    }
    // Move ranks out of the way first; (merchant_id, rank) is unique.
    await trx.updateTable("crm_tiers").set({ rank: sql`rank + 1000` }).where("merchant_id", "=", merchantId).execute();
    const keptIds: string[] = [];
    for (const [rank, tier] of sorted.entries()) {
      const values = {
        name: tier.name.trim(),
        rank,
        min_spend: tier.minSpend,
        earn_multiplier: tier.earnMultiplier.toFixed(2),
        benefits: tier.benefits?.trim() || null,
        color: tier.color.toLowerCase(),
      };
      if (tier.id) {
        await trx.updateTable("crm_tiers").set(values).where("id", "=", tier.id).where("merchant_id", "=", merchantId).execute();
        keptIds.push(tier.id);
      } else {
        const row = await trx
          .insertInto("crm_tiers")
          .values({ ...values, merchant_id: merchantId })
          .returning("id")
          .executeTakeFirstOrThrow();
        keptIds.push(row.id);
      }
    }
    const removed = [...existingIds].filter((id) => !keptIds.includes(id));
    if (removed.length > 0) {
      await trx.updateTable("crm_customers").set({ tier_id: null }).where("tier_id", "in", removed).execute();
      await trx.deleteFrom("crm_tiers").where("id", "in", removed).execute();
    }
    await reevaluateAllTiers(trx, merchantId, new Date(), "programme");
  });
}

/** Spend per customer inside the tier window, from completed orders. */
export async function windowSpend(db: CrmConn, merchantId: string, customerIds: string[] | null, since: Date) {
  let query = db
    .selectFrom("crm_orders")
    .select(["customer_id", sql<string>`sum(counted_spend)`.as("spend")])
    .where("merchant_id", "=", merchantId)
    .where("customer_id", "is not", null)
    .where("ordered_at", ">=", since)
    .groupBy("customer_id");
  if (customerIds) {
    if (customerIds.length === 0) return new Map<string, number>();
    query = query.where("customer_id", "in", customerIds);
  }
  const rows = await query.execute();
  return new Map(rows.map((row) => [row.customer_id as string, toInt(row.spend)]));
}

export function windowStart(now: Date, months: number): Date {
  return addMonths(now, -months);
}

export interface TierChange {
  customerId: string;
  fromTierId: string | null;
  toTierId: string | null;
  upgraded: boolean;
}

/**
 * Puts customers in the tier their window spend reaches and records every change. Used after an
 * order changes (reason spend), nightly (reason expiry, when old orders leave the window) and after
 * the tiers are edited (reason programme).
 */
export async function reevaluateTiers(
  db: CrmConn,
  merchantId: string,
  customerIds: string[],
  now: Date,
  reason: "spend" | "expiry" | "manual" | "programme",
): Promise<TierChange[]> {
  if (customerIds.length === 0) return [];
  const program = await ensureProgram(db, merchantId);
  const tiers = await listTiers(db, merchantId);
  if (tiers.length === 0) return [];
  const spend = await windowSpend(db, merchantId, customerIds, windowStart(now, program.tierWindowMonths));
  const customers = await db
    .selectFrom("crm_customers")
    .select(["id", "tier_id"])
    .where("merchant_id", "=", merchantId)
    .where("id", "in", customerIds)
    .where("status", "=", "active")
    .execute();
  const rankOf = new Map(tiers.map((tier) => [tier.id, tier.rank]));
  const changes: TierChange[] = [];
  for (const customer of customers) {
    const target = tierForSpend(tiers, spend.get(customer.id) ?? 0);
    const targetId = target?.id ?? null;
    if (targetId === customer.tier_id) continue;
    await db.updateTable("crm_customers").set({ tier_id: targetId, updated_at: now }).where("id", "=", customer.id).execute();
    await db
      .insertInto("crm_tier_changes")
      .values({
        merchant_id: merchantId,
        customer_id: customer.id,
        from_tier_id: customer.tier_id,
        to_tier_id: targetId,
        reason,
        changed_at: now,
      })
      .execute();
    const fromRank = customer.tier_id ? (rankOf.get(customer.tier_id) ?? -1) : -1;
    changes.push({
      customerId: customer.id,
      fromTierId: customer.tier_id,
      toTierId: targetId,
      // Being placed in the entry tier for the first time is not an upgrade worth a message.
      upgraded: (target?.rank ?? -1) > fromRank && (target?.rank ?? 0) > 0,
    });
  }
  return changes;
}

export async function reevaluateAllTiers(
  db: CrmConn,
  merchantId: string,
  now: Date,
  reason: "expiry" | "programme",
): Promise<TierChange[]> {
  const ids = await db
    .selectFrom("crm_customers")
    .select("id")
    .where("merchant_id", "=", merchantId)
    .where("status", "=", "active")
    .execute();
  const changes: TierChange[] = [];
  const all = ids.map((row) => row.id);
  for (let i = 0; i < all.length; i += 500) {
    changes.push(...(await reevaluateTiers(db, merchantId, all.slice(i, i + 500), now, reason)));
  }
  return changes;
}
