import { sql } from "kysely";
import { inTransaction, type CrmConn } from "./db";
import { CrmError } from "./errors";
import { readSavedProgram } from "./program";
import { STARTER_PRESETS } from "./starter";
import { saveVoucherProgram } from "./vouchers";

/** The Paket awal reward (50 poin, berlaku 30 hari): what "Tambah hadiah" starts from (#558). */
export const POINTS_REWARD_DEFAULT = STARTER_PRESETS.points.reward;

const POINTS_COST_MAX = 1_000_000;

/**
 * The merchant's catalogue reward guests can buy with points now: saved in the catalogue (not one made
 * for a single promo), switched on and not past its end date. One that starts later still counts, so the
 * card does not offer a second reward that would overlap it (`startsAt` lets the page say so). Counter and the guest page list the same
 * rows (`guest.ts`), so one reward here shows in both.
 */
export async function activePointsReward(db: CrmConn, merchantId: string, now = new Date()): Promise<{ id: string; name: string; freeDishId: string | null; pointsCost: number; startsAt: Date | null } | null> {
  const row = await db
    .selectFrom("crm_voucher_programs")
    .select(["id", "name", "free_dish_id", "points_cost", "starts_at"])
    .where("merchant_id", "=", merchantId)
    .where("points_cost", "is not", null)
    .where("is_active", "=", true)
    .where("is_one_off", "=", false)
    .where((eb) => eb.or([eb("ends_at", "is", null), eb("ends_at", ">", now)]))
    // A reward that is live today comes before one that starts later, so the page never calls a running reward "scheduled".
    .orderBy(sql`(starts_at IS NOT NULL AND starts_at > ${now})`)
    .orderBy("created_at")
    .limit(1)
    .executeTakeFirst();
  return row ? { id: row.id, name: row.name, freeDishId: row.free_dish_id, pointsCost: row.points_cost!, startsAt: row.starts_at } : null;
}

export interface PointsRewardResult {
  id: string;
  name: string;
  pointsCost: number;
  /** True when a double tap found the same reward already added. */
  duplicate: boolean;
}

/**
 * "Tambah hadiah" on Poin & hadiah (#558): a free dish for points, with the Paket awal reward's
 * validity, for a merchant whose points programme is saved and has no points reward yet. Another tap
 * for the same dish returns the first reward as it is saved. The dish must be on this merchant's menu.
 */
export async function addPointsReward(
  db: CrmConn,
  merchantId: string,
  input: { dishId: string; pointsCost: number },
  dishNames: ReadonlyMap<string, string>,
  now = new Date(),
): Promise<PointsRewardResult> {
  const dishName = dishNames.get(input.dishId);
  if (!dishName) throw new CrmError("Item hadiah tidak ditemukan di menu. Pilih item lain.");
  if (!Number.isInteger(input.pointsCost) || input.pointsCost < 1 || input.pointsCost > POINTS_COST_MAX) {
    throw new CrmError("Isi poin untuk menukar hadiah dengan angka bulat, paling sedikit 1.");
  }
  return inTransaction(db, async (trx) => {
    // One add per merchant at a time, so a double tap finds the first reward.
    await sql`SELECT pg_advisory_xact_lock(hashtextextended(${`crm:reward:${merchantId}`}, 0))`.execute(trx);
    const program = await readSavedProgram(trx, merchantId);
    if (!program) throw new CrmError("Mulai program poin dulu, lalu tambahkan hadiahnya.");
    if (program.mode === "stamps") throw new CrmError("Program ini memakai kartu stempel. Pilih hadiahnya di Hadiah kartu penuh.");
    const name = `Gratis ${dishName}`.slice(0, 80);
    const existing = await activePointsReward(trx, merchantId, now);
    if (existing) {
      if (existing.freeDishId === input.dishId && existing.pointsCost === input.pointsCost) return { id: existing.id, name: existing.name, pointsCost: existing.pointsCost, duplicate: true };
      throw new CrmError("Sudah ada hadiah poin. Ubah atau tambah hadiah lain di Voucher.");
    }
    const id = await saveVoucherProgram(trx, merchantId, null, {
      name,
      discountType: "free_dish",
      value: 0,
      maxDiscount: null,
      minSpend: 0,
      freeDishId: input.dishId,
      storeIds: null,
      channels: null,
      sharedCode: null,
      validDays: POINTS_REWARD_DEFAULT.validDays,
      startsAt: null,
      endsAt: null,
      usageLimit: null,
      perCustomerLimit: 1,
      pointsCost: input.pointsCost,
      minTierRank: 0,
      isActive: true,
    });
    return { id, name, pointsCost: input.pointsCost, duplicate: false };
  });
}
