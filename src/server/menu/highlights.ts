import "server-only";
import { sql, type Kysely, type Transaction } from "kysely";
import type { DB } from "@/server/db/types";
import { StoreAccessError, accessibleStoreIds, lockStore } from "@/server/stores/access";
import { hoursProblem, type HoursRange } from "@/server/stores/hours";
import { audit, type Actor } from "./service";
import { isUuid } from "./validation";

/**
 * What Servana Order puts forward: featured dishes, "goes well with" pairings between categories, and
 * the times a category or dish is on the menu (breakfast until 11:00, for example).
 */

export class HighlightError extends Error {}

type Db = Kysely<DB> | Transaction<DB>;

export const FEATURED_MAX = 12;
export const PAIRING_SUGGEST_MAX = 4;

const NO_STORE = "00000000-0000-0000-0000-000000000000";

/** Checks that the actor may change this scope: a store they manage, or every store (null). */
async function checkScope(trx: Transaction<DB>, actor: Actor, storeId: string | null) {
  if (storeId === null) {
    if (await accessibleStoreIds(trx, actor.merchantId, actor.membershipId)) {
      throw new HighlightError("Akun Anda hanya mengelola toko tertentu. Pilih toko Anda untuk mengubah ini.");
    }
    await trx.selectFrom("merchant_settings").select("merchant_id").where("merchant_id", "=", actor.merchantId).forUpdate().execute();
    return;
  }
  if (!isUuid(storeId)) throw new HighlightError("Toko tidak ditemukan.");
  try {
    await lockStore(trx, actor, storeId);
  } catch (error) {
    if (error instanceof StoreAccessError) throw new HighlightError("Toko tidak ditemukan.");
    throw error;
  }
}

// ---------------------------------------------------------------- featured dishes

/** The featured list for a scope, in order. `inherited` is true when a store has no list and shows the merchant's. */
export async function getFeatured(db: Db, merchantId: string, storeId: string | null): Promise<{ dishIds: string[]; inherited: boolean }> {
  const rows = await db
    .selectFrom("featured_dishes")
    .select(["store_id", "dish_id"])
    .where("merchant_id", "=", merchantId)
    .where((eb) => (storeId ? eb.or([eb("store_id", "is", null), eb("store_id", "=", storeId)]) : eb("store_id", "is", null)))
    .orderBy("sort_order")
    .execute();
  const own = storeId ? rows.filter((r) => r.store_id === storeId) : [];
  if (own.length) return { dishIds: own.map((r) => r.dish_id), inherited: false };
  return { dishIds: rows.filter((r) => r.store_id === null).map((r) => r.dish_id), inherited: storeId !== null };
}

/** Replaces the featured list of a scope. For a store, null clears its own list so it follows the merchant. */
export async function saveFeatured(db: Kysely<DB>, actor: Actor, storeId: string | null, dishIds: string[] | null): Promise<void> {
  if (dishIds) {
    if (dishIds.length > FEATURED_MAX) throw new HighlightError(`Paling banyak ${FEATURED_MAX} item unggulan.`);
    if (new Set(dishIds).size !== dishIds.length || !dishIds.every(isUuid)) throw new HighlightError("Daftar item tidak valid.");
  }
  if (storeId === null && dishIds === null) throw new HighlightError("Daftar item tidak valid.");
  await db.transaction().execute(async (trx) => {
    await checkScope(trx, actor, storeId);
    if (dishIds?.length) {
      const found = await trx
        .selectFrom("dishes")
        .select("id")
        .where("merchant_id", "=", actor.merchantId)
        .where("id", "in", dishIds)
        .where("kind", "=", "item")
        .where("is_active", "=", true)
        .where("deleted_at", "is", null)
        .execute();
      if (found.length !== dishIds.length) {
        throw new HighlightError("Ada item yang tidak ditemukan, sedang tidak dijual, atau bukan item menu.");
      }
    }
    const before = await getFeatured(trx, actor.merchantId, storeId);
    const scope = trx.deleteFrom("featured_dishes").where("merchant_id", "=", actor.merchantId);
    await (storeId ? scope.where("store_id", "=", storeId) : scope.where("store_id", "is", null)).execute();
    if (dishIds?.length) {
      await trx
        .insertInto("featured_dishes")
        .values(dishIds.map((dishId, index) => ({ merchant_id: actor.merchantId, store_id: storeId, dish_id: dishId, sort_order: index })))
        .execute();
    }
    await audit(trx, actor, "featured_dishes", storeId ?? actor.merchantId, before.inherited ? null : before.dishIds, dishIds);
  });
}

// ---------------------------------------------------------------- pairing rules

export interface PairingRule {
  id: string;
  whenCategoryId: string;
  suggestCategoryIds: string[];
}

export async function listPairingRules(db: Db, merchantId: string): Promise<PairingRule[]> {
  // In menu order, the order staff see the categories in.
  const rows = await db
    .selectFrom("pairing_rules as p")
    .innerJoin("categories as c", "c.id", "p.when_category_id")
    .select(["p.id", "p.when_category_id", "p.suggest_category_ids"])
    .where("p.merchant_id", "=", merchantId)
    .orderBy("c.sort_order")
    .orderBy("c.name")
    .execute();
  return rows.map((row) => ({ id: row.id, whenCategoryId: row.when_category_id, suggestCategoryIds: row.suggest_category_ids }));
}

/** Sets what a category is paired with; an empty list removes the pairing. */
export async function savePairingRule(db: Kysely<DB>, actor: Actor, whenCategoryId: string, suggestCategoryIds: string[]): Promise<void> {
  if (!isUuid(whenCategoryId) || !suggestCategoryIds.every(isUuid)) throw new HighlightError("Kategori tidak ditemukan.");
  const suggest = [...new Set(suggestCategoryIds)];
  if (suggest.includes(whenCategoryId)) throw new HighlightError("Kategori tidak bisa dipasangkan dengan dirinya sendiri.");
  if (suggest.length > PAIRING_SUGGEST_MAX) throw new HighlightError(`Paling banyak ${PAIRING_SUGGEST_MAX} kategori pasangan.`);
  await db.transaction().execute(async (trx) => {
    await checkScope(trx, actor, null);
    const found = await trx
      .selectFrom("categories")
      .select("id")
      .where("merchant_id", "=", actor.merchantId)
      .where("id", "in", [whenCategoryId, ...suggest])
      .execute();
    if (found.length !== suggest.length + 1) throw new HighlightError("Kategori tidak ditemukan.");
    const before = (await listPairingRules(trx, actor.merchantId)).find((r) => r.whenCategoryId === whenCategoryId) ?? null;
    if (suggest.length === 0) {
      await trx.deleteFrom("pairing_rules").where("merchant_id", "=", actor.merchantId).where("when_category_id", "=", whenCategoryId).execute();
    } else {
      await trx
        .insertInto("pairing_rules")
        .values({ merchant_id: actor.merchantId, when_category_id: whenCategoryId, suggest_category_ids: suggest })
        .onConflict((oc) => oc.columns(["merchant_id", "when_category_id"]).doUpdateSet({ suggest_category_ids: suggest }))
        .execute();
    }
    await audit(trx, actor, "pairing_rules", whenCategoryId, before?.suggestCategoryIds ?? null, suggest);
  });
}

// ---------------------------------------------------------------- menu schedules

export type ScheduleTarget = { categoryId: string } | { dishId: string };

function targetColumn(target: ScheduleTarget): ["category_id" | "dish_id", string] {
  return "categoryId" in target ? ["category_id", target.categoryId] : ["dish_id", target.dishId];
}

async function checkTarget(db: Db, merchantId: string, target: ScheduleTarget) {
  const [, id] = targetColumn(target);
  if (!isUuid(id)) throw new HighlightError("Menu tidak ditemukan.");
  const found =
    "categoryId" in target
      ? await db.selectFrom("categories").select("id").where("merchant_id", "=", merchantId).where("id", "=", id).executeTakeFirst()
      : await db
          .selectFrom("dishes")
          .select("id")
          .where("merchant_id", "=", merchantId)
          .where("id", "=", id)
          .where("deleted_at", "is", null)
          .executeTakeFirst();
  if (!found) throw new HighlightError("Menu tidak ditemukan.");
}

/** Schedule ranges of one category or dish in a scope. `inherited` as for featured dishes. */
export async function getSchedule(
  db: Db,
  merchantId: string,
  target: ScheduleTarget,
  storeId: string | null,
): Promise<{ ranges: HoursRange[]; inherited: boolean }> {
  await checkTarget(db, merchantId, target);
  const [column, id] = targetColumn(target);
  const rows = await db
    .selectFrom("menu_schedules")
    .select(["store_id", "always_on", "day_of_week", "start_time", "end_time"])
    .where(column, "=", id)
    .where((eb) => (storeId ? eb.or([eb("store_id", "is", null), eb("store_id", "=", storeId)]) : eb("store_id", "is", null)))
    .orderBy("day_of_week")
    .orderBy("start_time")
    .execute();
  const ranges = (list: typeof rows) => list.flatMap(scheduleRange);
  // A store's own rows win, including an "always on" row that means no ranges at all.
  const own = storeId ? rows.filter((r) => r.store_id === storeId) : [];
  if (own.length) return { ranges: ranges(own), inherited: false };
  return { ranges: ranges(rows.filter((r) => r.store_id === null)), inherited: storeId !== null };
}

/** One stored schedule row as a range; an "always on" row stands for no ranges at all. */
function scheduleRange(row: { always_on: boolean; day_of_week: number; start_time: string; end_time: string }): HoursRange[] {
  if (row.always_on) return [];
  return [{ day: row.day_of_week, open: row.start_time.slice(0, 5), close: row.end_time.slice(0, 5) }];
}

/**
 * Replaces when a category or dish is on the menu, for every store (null) or one store. No ranges means
 * always on the menu, and for a store that is kept as its own "always on" row so it overrides the
 * merchant's schedule; null clears a store's own schedule so it follows the merchant's again.
 */
export async function saveSchedule(
  db: Kysely<DB>,
  actor: Actor,
  target: ScheduleTarget,
  storeId: string | null,
  ranges: HoursRange[] | null,
): Promise<void> {
  if (ranges) {
    const problem = hoursProblem(ranges);
    if (problem) throw new HighlightError(problem);
  }
  if (storeId === null && ranges === null) throw new HighlightError("Jadwal tidak valid.");
  await db.transaction().execute(async (trx) => {
    await checkScope(trx, actor, storeId);
    await checkTarget(trx, actor.merchantId, target);
    const [column, id] = targetColumn(target);
    const before = await getSchedule(trx, actor.merchantId, target, storeId);
    await trx
      .deleteFrom("menu_schedules")
      .where(column, "=", id)
      .where(sql<boolean>`coalesce(store_id, ${NO_STORE}::uuid) = ${storeId ?? NO_STORE}::uuid`)
      .execute();
    if (ranges && ranges.length === 0 && storeId !== null) {
      // Every day, all day: what "always on" means, even to a version that does not read the flag.
      await trx
        .insertInto("menu_schedules")
        .values(
          [1, 2, 3, 4, 5, 6, 7].map((day) => ({
            category_id: column === "category_id" ? id : null,
            dish_id: column === "dish_id" ? id : null,
            store_id: storeId,
            day_of_week: day,
            start_time: "00:00",
            end_time: "24:00",
            always_on: true,
          })),
        )
        .execute();
    }
    if (ranges?.length) {
      await trx
        .insertInto("menu_schedules")
        .values(
          ranges.map((r) => ({
            category_id: column === "category_id" ? id : null,
            dish_id: column === "dish_id" ? id : null,
            store_id: storeId,
            day_of_week: r.day,
            start_time: r.open,
            end_time: r.close,
          })),
        )
        .execute();
    }
    await audit(trx, actor, "menu_schedules", id, before.inherited ? null : before.ranges, ranges && { storeId, ranges });
  });
}

/** Every schedule of a merchant's menu that applies to one store: its own where it has one, else the merchant's. */
export async function loadStoreSchedules(
  db: Db,
  merchantId: string,
  storeId: string,
): Promise<{ categories: Map<string, HoursRange[]>; dishes: Map<string, HoursRange[]> }> {
  const rows = await db
    .selectFrom("menu_schedules as ms")
    .leftJoin("categories as c", "c.id", "ms.category_id")
    .leftJoin("dishes as d", "d.id", "ms.dish_id")
    .select(["ms.category_id", "ms.dish_id", "ms.store_id", "ms.always_on", "ms.day_of_week", "ms.start_time", "ms.end_time"])
    .where((eb) => eb.or([eb("c.merchant_id", "=", merchantId), eb("d.merchant_id", "=", merchantId)]))
    .where((eb) => eb.or([eb("ms.store_id", "is", null), eb("ms.store_id", "=", storeId)]))
    .execute();
  const collect = (key: "category_id" | "dish_id") => {
    const own = new Map<string, HoursRange[]>();
    const shared = new Map<string, HoursRange[]>();
    for (const row of rows) {
      const id = row[key];
      if (!id) continue;
      const map = row.store_id ? own : shared;
      // An "always on" row adds no range but still marks the store as having its own schedule.
      map.set(id, [...(map.get(id) ?? []), ...scheduleRange(row)]);
    }
    for (const [id, list] of shared) if (!own.has(id)) own.set(id, list);
    return own;
  };
  return { categories: collect("category_id"), dishes: collect("dish_id") };
}
