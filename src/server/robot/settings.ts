import "server-only";
import type { Kysely } from "kysely";
import type { DB } from "@/server/db/types";
import { randomUUID } from "node:crypto";
import { dineInModeOf } from "@/lib/stores/channel-rules";
import type { KakServiPersona } from "@/lib/ordering/kak-servi-persona";
import { processBrandImage } from "@/server/brand/images";
import type { ObjectStorage } from "@/server/storage/object-storage";
import { SPLIT_PRESETS, type ArmWeights, type SplitKey } from "./arms";
import { unformatNumber } from "@/lib/number-input";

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
const OFFER_LEVELS = ["off", "soft", "active"] as const;
export type OfferLevel = (typeof OFFER_LEVELS)[number];

/** The ways of offering that run today, each with its own switch (ROB-05a, 05b, 05c to 05f). */
export const BUILT_WAYS = ["complement", "together", "context", "bundle", "upsize", "threshold", "headcount", "favourite", "newdish"] as const;

/** The threshold the merchant sets for the nudge «tambah Rp X lagi untuk ...» (ROB-05d): whole rupiah, and a short reward in the merchant's words. */
export interface OfferThreshold {
  rupiah: number;
  reward: string;
}
const THRESHOLD_MIN = 1_000;
const THRESHOLD_MAX = 5_000_000;
const REWARD_MAX_LENGTH = 60;

/** Reads the two Studio fields. Both empty clears the threshold; one without the other, an amount outside the range, or a reward that says «toko» (a guest sees «cabang») is refused. */
export function parseThreshold(rawRupiah: unknown, rawReward: unknown): OfferThreshold | null {
  const digits = typeof rawRupiah === "string" ? unformatNumber(rawRupiah) : "";
  const reward = typeof rawReward === "string" ? rawReward.trim().replace(/\s+/g, " ") : "";
  if (!digits && !reward) return null;
  if (!/^\d{1,9}$/.test(digits) || Number(digits) < THRESHOLD_MIN || Number(digits) > THRESHOLD_MAX) {
    throw new RobotSettingsError(`Ambang: angka rupiah utuh antara ${THRESHOLD_MIN.toLocaleString("id-ID")} dan ${THRESHOLD_MAX.toLocaleString("id-ID")}.`, "thresholdRupiah", "input");
  }
  if (!reward || [...reward].length > REWARD_MAX_LENGTH) throw new RobotSettingsError(`Hadiah: 1 sampai ${REWARD_MAX_LENGTH} huruf.`, "thresholdReward", "input");
  if (/\btoko\b/i.test(reward)) throw new RobotSettingsError("Hadiah: tulis «cabang», bukan «toko».", "thresholdReward", "input");
  return { rupiah: Number(digits), reward };
}

export interface RobotSettings {
  displayName: string;
  /** The merchant's own picture, or null for the built-in avatar. */
  avatarUrl: string | null;
  offerLevel: OfferLevel;
  /** Ways the merchant switched off; the level decides the rest. */
  waysOff: string[];
  /** The weights of the random split into control, core and full (ROB-06a); everyone in full means no split. */
  arms: ArmWeights;
  /** The threshold nudge's amount and reward; null while the merchant has not set both (ROB-05d). */
  threshold: OfferThreshold | null;
  /** Kak Servi in the WhatsApp order chat (ROB-05g): the greeting names the assistant and offers may follow an order summary. Off until the merchant turns it on. */
  waEnabled: boolean;
}

/** A merchant with no row has the default name and offers nothing. */
export async function getRobotSettings(db: Kysely<DB>, merchantId: string): Promise<RobotSettings> {
  const row = await db.selectFrom("robot_settings").select(["display_name", "avatar_url", "offer_level", "offer_ways_off", "arm_control_pct", "arm_core_pct", "arm_full_pct", "threshold_rupiah", "threshold_reward", "wa_enabled"]).where("merchant_id", "=", merchantId).executeTakeFirst();
  return {
    displayName: row?.display_name ?? DEFAULT_NAME,
    avatarUrl: row?.avatar_url ?? null,
    offerLevel: OFFER_LEVELS.find((l) => l === row?.offer_level) ?? "off",
    waysOff: row?.offer_ways_off ?? [],
    arms: row ? { control: row.arm_control_pct, core: row.arm_core_pct, full: row.arm_full_pct } : SPLIT_PRESETS.none,
    threshold: row?.threshold_rupiah && row.threshold_reward ? { rupiah: row.threshold_rupiah, reward: row.threshold_reward } : null,
    waEnabled: row?.wa_enabled ?? false,
  };
}

/** Turns Kak Servi's name and offers in the WhatsApp order chat on or off for the merchant. */
export async function saveWaEnabled(db: Kysely<DB>, merchantId: string, on: boolean, now = new Date()): Promise<void> {
  await db
    .insertInto("robot_settings")
    .values({ merchant_id: merchantId, wa_enabled: on, updated_at: now })
    .onConflict((oc) => oc.column("merchant_id").doUpdateSet({ wa_enabled: on, updated_at: now }))
    .execute();
}

/** The name and picture guests see, for the one merchant. */
export async function kakServiPersona(db: Kysely<DB>, merchantId: string): Promise<KakServiPersona> {
  const row = await db.selectFrom("robot_settings").select(["display_name", "avatar_url"]).where("merchant_id", "=", merchantId).executeTakeFirst();
  return { name: row?.display_name || DEFAULT_NAME, avatarUrl: row?.avatar_url ?? null };
}

export async function saveCharacter(db: Kysely<DB>, merchantId: string, rawName: unknown, now = new Date()): Promise<void> {
  const name = typeof rawName === "string" ? rawName.trim().replace(/\s+/g, " ") : "";
  // Count characters as the column does (code points), so a name of 30 emoji is accepted.
  if (!name || [...name].length > MAX_NAME_LENGTH) throw new RobotSettingsError(`Nama: 1 sampai ${MAX_NAME_LENGTH} huruf.`, "displayName", "input");
  // The name is shown in guest text and read aloud: no markup characters and no control characters.
  if (/[<>\p{Cc}]/u.test(name)) throw new RobotSettingsError("Nama tidak boleh memuat tanda < atau >.", "displayName", "input");
  await db
    .insertInto("robot_settings")
    .values({ merchant_id: merchantId, display_name: name, updated_at: now })
    .onConflict((oc) => oc.column("merchant_id").doUpdateSet({ display_name: name, updated_at: now }))
    .execute();
}

/**
 * Sets the picture guests see for Kak Servi, or removes it (`file` null) so the built-in avatar shows. As for brand images,
 * the new file is stored before the row changes and the old one is deleted after the change is committed.
 */
export async function setRobotAvatar(db: Kysely<DB>, storage: ObjectStorage, merchantId: string, file: Uint8Array | null, now = new Date()): Promise<void> {
  let stored: { key: string; url: string } | null = null;
  if (file) {
    const image = await processBrandImage(file, "avatar");
    const key = `merchants/${merchantId}/robot/${randomUUID()}.${image.extension}`;
    await storage.put(key, image.body, image.contentType);
    stored = { key, url: storage.publicUrl(key) };
  }
  let oldKey: string | null = null;
  try {
    await db.transaction().execute(async (trx) => {
      oldKey = (await trx.selectFrom("robot_settings").select("avatar_key").where("merchant_id", "=", merchantId).forUpdate().executeTakeFirst())?.avatar_key ?? null;
      const values = { avatar_url: stored?.url ?? null, avatar_key: stored?.key ?? null, updated_at: now };
      await trx.insertInto("robot_settings").values({ merchant_id: merchantId, ...values }).onConflict((oc) => oc.column("merchant_id").doUpdateSet(values)).execute();
    });
  } catch (error) {
    if (stored) await storage.delete(stored.key).catch(() => undefined);
    throw error;
  }
  const replaced = oldKey as string | null;
  if (replaced) await storage.delete(replaced).catch((error) => console.warn("kak servi avatar left in storage", { key: replaced, error: error instanceof Error ? error.message : String(error) }));
}

export async function getExcludedCategoryIds(db: Kysely<DB>, merchantId: string): Promise<string[]> {
  const rows = await db.selectFrom("robot_offer_excluded_categories").select("category_id").where("merchant_id", "=", merchantId).execute();
  return rows.map((r) => r.category_id);
}

/** Sets the level, the ways that stay on (all built ways when not given), the split, the threshold and the excluded categories, in one transaction; a category of another merchant is refused. The split is one of the presets; when not given it stays as it is. The threshold is the two Studio fields (`parseThreshold`); when not given it stays as it is. */
export async function saveOfferRules(
  db: Kysely<DB>,
  merchantId: string,
  rawLevel: unknown,
  rawCategoryIds: readonly string[],
  waysOn: readonly string[] = BUILT_WAYS,
  rawSplit?: unknown,
  rawThreshold?: { rupiah: unknown; reward: unknown },
  now = new Date(),
): Promise<void> {
  const level = OFFER_LEVELS.find((l) => l === rawLevel);
  if (!level) throw new RobotSettingsError("Pilih tingkat tawaran.", "offerLevel", "input");
  const split = rawSplit === undefined ? null : (Object.keys(SPLIT_PRESETS) as SplitKey[]).find((key) => key === rawSplit);
  if (rawSplit !== undefined && !split) throw new RobotSettingsError("Pilih cara membagi tamu.", "split", "input");
  const weights = split ? SPLIT_PRESETS[split] : null;
  const threshold = rawThreshold ? parseThreshold(rawThreshold.rupiah, rawThreshold.reward) : undefined;
  const thresholdColumns = threshold === undefined ? {} : { threshold_rupiah: threshold?.rupiah ?? null, threshold_reward: threshold?.reward ?? null };
  const armColumns = weights ? { arm_control_pct: weights.control, arm_core_pct: weights.core, arm_full_pct: weights.full } : {};
  const ids = [...new Set(rawCategoryIds)];
  const waysOff = BUILT_WAYS.filter((way) => !waysOn.includes(way));
  await db.transaction().execute(async (trx) => {
    if (ids.length > 0) {
      const own = await trx.selectFrom("categories").select("id").where("merchant_id", "=", merchantId).where("id", "in", ids).execute();
      if (own.length !== ids.length) throw new RobotSettingsError("Kategori tidak ditemukan.");
    }
    await trx
      .insertInto("robot_settings")
      .values({ merchant_id: merchantId, offer_level: level, offer_ways_off: waysOff, ...armColumns, ...thresholdColumns, updated_at: now })
      .onConflict((oc) => oc.column("merchant_id").doUpdateSet({ offer_level: level, offer_ways_off: waysOff, ...armColumns, ...thresholdColumns, updated_at: now }))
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
  /**
   * Whether guests at a table can send the call «Panggil staf» makes, from the branch's dine-in channel: "ready", "mode"
   * (the channel is not QR meja), "service" («Panggil pelayan» is off) or "no_channel" (the branch has no dine-in channel). Studio says so, as the switch alone shows nothing.
   */
  tableCall: "ready" | "mode" | "service" | "no_channel";
}

/** Every active branch of the merchant with its web chat switch (a branch with no row is off) and its «Panggil staf» button switch (no row is on). */
export async function listStoreWeb(db: Kysely<DB>, merchantId: string): Promise<StoreWeb[]> {
  const [stores, rows, channels] = await Promise.all([
    db
      .selectFrom("stores")
      .select(["id", "name"])
      .where("merchant_id", "=", merchantId)
      .where("is_active", "=", true)
      .where("deleted_at", "is", null)
      .orderBy("name")
      .execute(),
    db.selectFrom("robot_store_settings").select(["store_id", "web_enabled", "call_staff_enabled"]).where("merchant_id", "=", merchantId).execute(),
    db
      .selectFrom("store_channels")
      .innerJoin("stores", "stores.id", "store_channels.store_id")
      .select(["store_channels.store_id", "store_channels.dine_in_mode", "store_channels.call_waiter_enabled"])
      .where("stores.merchant_id", "=", merchantId)
      .where("store_channels.channel", "=", "dine_in")
      .execute(),
  ]);
  return stores.map((s) => {
    const channel = channels.find((c) => c.store_id === s.id);
    const tableCall = !channel ? "no_channel" : dineInModeOf(channel.dine_in_mode) !== "table_qr" ? "mode" : channel.call_waiter_enabled ? "ready" : "service";
    return {
      storeId: s.id,
      storeName: s.name,
      webEnabled: rows.find((r) => r.store_id === s.id)?.web_enabled ?? false,
      callStaffEnabled: rows.find((r) => r.store_id === s.id)?.call_staff_enabled ?? true,
      tableCall,
    } satisfies StoreWeb;
  });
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

/** Whether the «Panggil staf» button may show at this branch (ROB-01d): a branch with no row is on. The guest side also needs the branch's «Panggil pelayan» service. */
export async function isCallStaffEnabled(db: Kysely<DB>, merchantId: string, storeId: string): Promise<boolean> {
  const row = await db
    .selectFrom("robot_store_settings")
    .select("call_staff_enabled")
    .where("merchant_id", "=", merchantId)
    .where("store_id", "=", storeId)
    .executeTakeFirst();
  return row?.call_staff_enabled ?? true;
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
