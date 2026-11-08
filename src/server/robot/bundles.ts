import "server-only";
import type { Kysely } from "kysely";
import type { DB } from "@/server/db/types";
import { isUuid } from "@/server/menu/validation";
import { RobotSettingsError } from "./settings";

/**
 * The packages a merchant sets for Kak Servi's "paket hemat" (ROB-05b, ADR-107): a menu item that is the package, and the
 * 2 to 4 menu items it replaces. Only the composition lives here; the package's price is the package item's own price in the
 * menu. Every query is scoped by `merchant_id`; the Studio page checks `wa_order.manage` before calling these.
 */

export const BUNDLE_MIN_ITEMS = 2;
export const BUNDLE_MAX_ITEMS = 4;
export const MAX_BUNDLES = 20;

export interface Bundle {
  id: string;
  bundleDishId: string;
  componentDishIds: string[];
}

/** The merchant's packages, oldest first. */
export async function listBundles(db: Kysely<DB>, merchantId: string): Promise<Bundle[]> {
  const [bundles, items] = await Promise.all([
    db.selectFrom("robot_bundles").select(["id", "bundle_dish_id"]).where("merchant_id", "=", merchantId).orderBy("created_at").orderBy("id").execute(),
    db
      .selectFrom("robot_bundle_items as i")
      .innerJoin("robot_bundles as b", "b.id", "i.bundle_id")
      .select(["i.bundle_id", "i.dish_id"])
      .where("b.merchant_id", "=", merchantId)
      .orderBy("i.dish_id")
      .execute(),
  ]);
  return bundles.map((b) => ({ id: b.id, bundleDishId: b.bundle_dish_id, componentDishIds: items.filter((i) => i.bundle_id === b.id).map((i) => i.dish_id) }));
}

/** Saves one package. The package item and every item it replaces must be active menu items of this merchant; the package is not one of its own parts. Saving a package item again replaces its parts. */
export async function saveBundle(db: Kysely<DB>, merchantId: string, rawBundleDishId: unknown, rawComponentIds: readonly unknown[]): Promise<void> {
  const bundleDishId = typeof rawBundleDishId === "string" && isUuid(rawBundleDishId) ? rawBundleDishId : null;
  if (!bundleDishId) throw new RobotSettingsError("Pilih item menu untuk paketnya.", "bundleDishId", "input");
  const componentIds = [...new Set(rawComponentIds.filter((v): v is string => typeof v === "string" && isUuid(v)))];
  if (componentIds.length < BUNDLE_MIN_ITEMS || componentIds.length > BUNDLE_MAX_ITEMS) {
    throw new RobotSettingsError(`Pilih ${BUNDLE_MIN_ITEMS} sampai ${BUNDLE_MAX_ITEMS} item yang diganti paket, masing-masing berbeda.`, "componentDishIds", "input");
  }
  if (componentIds.includes(bundleDishId)) throw new RobotSettingsError("Item paket tidak boleh sekaligus salah satu item yang diganti.", "bundleDishId", "input");
  await db.transaction().execute(async (trx) => {
    const ids = [bundleDishId, ...componentIds];
    const own = await trx.selectFrom("dishes").select("id").where("merchant_id", "=", merchantId).where("kind", "=", "item").where("is_active", "=", true).where("deleted_at", "is", null).where("id", "in", ids).execute();
    if (own.length !== ids.length) throw new RobotSettingsError("Item menu tidak ditemukan.");
    const existing = await trx.selectFrom("robot_bundles").select(["id", "bundle_dish_id"]).where("merchant_id", "=", merchantId).forUpdate().execute();
    const same = existing.find((b) => b.bundle_dish_id === bundleDishId);
    if (!same && existing.length >= MAX_BUNDLES) throw new RobotSettingsError(`Paling banyak ${MAX_BUNDLES} paket.`);
    const bundleId = same?.id ?? (await trx.insertInto("robot_bundles").values({ merchant_id: merchantId, bundle_dish_id: bundleDishId }).returning("id").executeTakeFirstOrThrow()).id;
    await trx.deleteFrom("robot_bundle_items").where("bundle_id", "=", bundleId).execute();
    await trx.insertInto("robot_bundle_items").values(componentIds.map((dish_id) => ({ bundle_id: bundleId, dish_id }))).execute();
  });
}

/** Removes one package of this merchant. Another merchant's id changes nothing. */
export async function deleteBundle(db: Kysely<DB>, merchantId: string, rawId: unknown): Promise<void> {
  if (typeof rawId !== "string" || !isUuid(rawId)) throw new RobotSettingsError("Paket tidak ditemukan.");
  await db.deleteFrom("robot_bundles").where("merchant_id", "=", merchantId).where("id", "=", rawId).execute();
}
