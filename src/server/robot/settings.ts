import "server-only";
import type { Kysely } from "kysely";
import type { DB } from "@/server/db/types";

/**
 * What a merchant sets for Kak Servi in Studio (ROB-01b, ADR-107): the name guests see, how far it may offer an
 * extra dish, the categories it never offers from, and the web chat switch per branch. Every query is scoped by
 * `merchant_id`; the page and the actions check `wa_order.manage` before calling these. Nothing is on by default.
 */

export class RobotSettingsError extends Error {
  constructor(
    message: string,
    readonly field?: string,
    /** What telemetry records: bad input (a typo) or a business rule (a branch or category that is not theirs). */
    readonly kind: "input" | "rule" = "rule",
  ) {
    super(message);
  }
}

export const DEFAULT_NAME = "Kak Servi";
export const MAX_NAME_LENGTH = 30;
export const OFFER_LEVELS = ["off", "soft", "active"] as const;
export type OfferLevel = (typeof OFFER_LEVELS)[number];

/** The ways of offering that run today, each with its own switch (ROB-05a). The other ways are later cards. */
export const BUILT_WAYS = ["complement", "together", "context"] as const;

export interface RobotSettings {
  displayName: string;
  offerLevel: OfferLevel;
  /** Ways the merchant switched off; the level decides the rest. */
  waysOff: string[];
}

/** A merchant with no row has the default name and offers nothing. */
export async function getRobotSettings(db: Kysely<DB>, merchantId: string): Promise<RobotSettings> {
  const row = await db.selectFrom("robot_settings").select(["display_name", "offer_level", "offer_ways_off"]).where("merchant_id", "=", merchantId).executeTakeFirst();
  return { displayName: row?.display_name ?? DEFAULT_NAME, offerLevel: OFFER_LEVELS.find((l) => l === row?.offer_level) ?? "off", waysOff: row?.offer_ways_off ?? [] };
}

export async function saveCharacter(db: Kysely<DB>, merchantId: string, rawName: unknown, now = new Date()): Promise<void> {
  const name = typeof rawName === "string" ? rawName.trim().replace(/\s+/g, " ") : "";
  // Count characters as the column does (code points), so a name of 30 emoji is accepted.
  if (!name || [...name].length > MAX_NAME_LENGTH) throw new RobotSettingsError(`Nama: 1 sampai ${MAX_NAME_LENGTH} huruf.`, "displayName", "input");
  await db
    .insertInto("robot_settings")
    .values({ merchant_id: merchantId, display_name: name, updated_at: now })
    .onConflict((oc) => oc.column("merchant_id").doUpdateSet({ display_name: name, updated_at: now }))
    .execute();
}

export async function getExcludedCategoryIds(db: Kysely<DB>, merchantId: string): Promise<string[]> {
  const rows = await db.selectFrom("robot_offer_excluded_categories").select("category_id").where("merchant_id", "=", merchantId).execute();
  return rows.map((r) => r.category_id);
}

/** Sets the level, the ways that stay on (all built ways when not given) and the excluded categories, in one transaction; a category of another merchant is refused. */
export async function saveOfferRules(
  db: Kysely<DB>,
  merchantId: string,
  rawLevel: unknown,
  rawCategoryIds: readonly string[],
  waysOn: readonly string[] = BUILT_WAYS,
  now = new Date(),
): Promise<void> {
  const level = OFFER_LEVELS.find((l) => l === rawLevel);
  if (!level) throw new RobotSettingsError("Pilih tingkat tawaran.", "offerLevel", "input");
  const ids = [...new Set(rawCategoryIds)];
  const waysOff = BUILT_WAYS.filter((way) => !waysOn.includes(way));
  await db.transaction().execute(async (trx) => {
    if (ids.length > 0) {
      const own = await trx.selectFrom("categories").select("id").where("merchant_id", "=", merchantId).where("id", "in", ids).execute();
      if (own.length !== ids.length) throw new RobotSettingsError("Kategori tidak ditemukan.");
    }
    await trx
      .insertInto("robot_settings")
      .values({ merchant_id: merchantId, offer_level: level, offer_ways_off: waysOff, updated_at: now })
      .onConflict((oc) => oc.column("merchant_id").doUpdateSet({ offer_level: level, offer_ways_off: waysOff, updated_at: now }))
      .execute();
    await trx.deleteFrom("robot_offer_excluded_categories").where("merchant_id", "=", merchantId).execute();
    if (ids.length > 0) await trx.insertInto("robot_offer_excluded_categories").values(ids.map((category_id) => ({ merchant_id: merchantId, category_id }))).execute();
  });
}

export interface StoreWeb {
  storeId: string;
  storeName: string;
  webEnabled: boolean;
  callStaffEnabled: boolean;
}

/** Every active branch of the merchant with its web chat switch (a branch with no row is off) and its «Panggil staf» button switch (no row is on). */
export async function listStoreWeb(db: Kysely<DB>, merchantId: string): Promise<StoreWeb[]> {
  const [stores, rows] = await Promise.all([
    db
      .selectFrom("stores")
      .select(["id", "name"])
      .where("merchant_id", "=", merchantId)
      .where("is_active", "=", true)
      .where("deleted_at", "is", null)
      .orderBy("name")
      .execute(),
    db.selectFrom("robot_store_settings").select(["store_id", "web_enabled", "call_staff_enabled"]).where("merchant_id", "=", merchantId).execute(),
  ]);
  return stores.map((s) => ({ storeId: s.id, storeName: s.name, webEnabled: rows.find((r) => r.store_id === s.id)?.web_enabled ?? false,
    callStaffEnabled: rows.find((r) => r.store_id === s.id)?.call_staff_enabled ?? true,
  }));
}

export async function isWebEnabled(db: Kysely<DB>, merchantId: string, storeId: string): Promise<boolean> {
  const row = await db
    .selectFrom("robot_store_settings")
    .select("web_enabled")
    .where("merchant_id", "=", merchantId)
    .where("store_id", "=", storeId)
    .executeTakeFirst();
  return row?.web_enabled ?? false;
}

/** Sets the web chat and «Panggil staf» switches of every active branch in one go: on for the ids given, off for the rest. Ids that are not the merchant's own branches are ignored. */
export async function saveWebSwitches(db: Kysely<DB>, merchantId: string, enabledStoreIds: ReadonlySet<string>, callStaffStoreIds: ReadonlySet<string>, now = new Date()): Promise<void> {
  const stores = await listStoreWeb(db, merchantId);
  if (stores.length === 0) return;
  await db
    .insertInto("robot_store_settings")
    .values(stores.map((s) => ({ merchant_id: merchantId, store_id: s.storeId, web_enabled: enabledStoreIds.has(s.storeId), call_staff_enabled: callStaffStoreIds.has(s.storeId), updated_at: now })))
    .onConflict((oc) => oc.columns(["merchant_id", "store_id"]).doUpdateSet((eb) => ({ web_enabled: eb.ref("excluded.web_enabled"), call_staff_enabled: eb.ref("excluded.call_staff_enabled"), updated_at: now })))
    .execute();
}
