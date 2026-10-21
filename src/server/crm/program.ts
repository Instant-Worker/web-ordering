import { sql } from "kysely";
import { addMonths } from "./dates";
import { inTransaction, toInt, type CrmConn } from "./db";
import { CrmError } from "./errors";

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
  // "Pelanggan", not "Member" (spec §5; #544 point 9). Only new merchants get it: a stored level keeps
  // its name until the owner renames it (D9).
  { name: "Pelanggan", rank: 0, minSpend: 0, earnMultiplier: 1, benefits: null, color: "#8a8f98" },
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
};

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
 * new merchant's first order already earns points.
 */
export async function ensureProgram(db: CrmConn, merchantId: string): Promise<Program> {
  return inTransaction(db, async (trx) => {
    const existing = await trx.selectFrom("crm_programs").selectAll().where("merchant_id", "=", merchantId).executeTakeFirst();
    if (existing) return toProgram(existing);
    const inserted = await trx
      .insertInto("crm_programs")
      .values({ merchant_id: merchantId })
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
  if (input.pointValue > input.spendPerPoint) {
    throw new CrmError("Nilai 1 poin tidak boleh lebih besar dari belanja untuk mendapat 1 poin.");
  }
}

export async function saveProgram(db: CrmConn, merchantId: string, input: ProgramInput): Promise<Program> {
  validateProgram(input);
  await ensureProgram(db, merchantId);
  const row = await db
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
      updated_at: new Date(),
      saved_at: new Date(),
    })
    .where("merchant_id", "=", merchantId)
    .returningAll()
    .executeTakeFirstOrThrow();
  return toProgram(row);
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
