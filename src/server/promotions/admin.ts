import "server-only";
import { sql, type Kysely, type Transaction } from "kysely";
import type { DB } from "@/server/db/types";
import { audit, type Actor } from "@/server/menu/service";
import { PRICE_MAX_RUPIAH, isUuid } from "@/server/menu/validation";
import { accessibleStoreIds } from "@/server/stores/access";
import { OWN_CHANNELS } from "@/server/stores/config";
import { localClock } from "@/server/stores/hours";
import { PROMOTION_KINDS, type PromotionKind, type PromotionRule, type PromotionValueType } from "./engine";
import { loadPromotionRules, RELEASED_STATUSES } from "./runtime";

/*
 * Promotions as Servana Studio sets them up (ADR-044). A promo applies to every store of the
 * merchant, so only staff who manage the whole merchant may change one, as with charges.
 */

export class PromotionConfigError extends Error {}

type Db = Kysely<DB> | Transaction<DB>;

export type PromotionInput = Omit<PromotionRule, "id">;

const DATE = /^\d{4}-\d{2}-\d{2}$/;
const TIME = /^([01]\d|2[0-3]):[0-5]\d$/;
const VALUE_TYPES: Record<PromotionKind, readonly PromotionValueType[]> = {
  bill_discount: ["percent", "amount"],
  dish_discount: ["percent", "amount"],
  special_price: ["fixed_price"],
  buy_x_get_y: ["percent"],
  free_item: ["free_item"],
};

function realDate(value: string): boolean {
  if (!DATE.test(value)) return false;
  const date = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

const fail = (message: string): never => {
  throw new PromotionConfigError(message);
};

const wholeRupiah = (value: number | null, label: string, min = 1) => {
  if (value !== null && (!Number.isInteger(value) || value < min || value > PRICE_MAX_RUPIAH)) fail(`${label} harus angka rupiah bulat.`);
};

/** Checks a promo and returns it tidied (sorted ids, no duplicates); throws PromotionConfigError with the first problem. Pure. */
export function checkPromotionInput(input: PromotionInput): PromotionInput {
  const name = input.name.trim().replace(/\s+/g, " ");
  if (!name || name.length > 60) fail("Nama promo 1–60 karakter.");
  if (!PROMOTION_KINDS.includes(input.kind)) fail("Jenis promo tidak dikenal.");
  if (!VALUE_TYPES[input.kind].includes(input.valueType)) fail("Bentuk potongan tidak cocok dengan jenis promo.");
  if (!Number.isInteger(input.value)) fail("Isi besar potongan dengan angka bulat.");

  if (input.valueType === "percent" && (input.value < 1 || input.value > 100)) fail("Persen antara 1 dan 100.");
  if (input.valueType === "amount") wholeRupiah(input.value, "Potongan");
  if (input.valueType === "fixed_price") wholeRupiah(input.value, "Harga promo");
  if (input.valueType === "free_item" && (input.value < 1 || input.value > 10)) fail("Jumlah item gratis antara 1 dan 10.");
  if (input.maxDiscount !== null && input.valueType !== "percent") fail("Maksimal potongan hanya untuk potongan persen.");
  wholeRupiah(input.maxDiscount, "Maksimal potongan");
  wholeRupiah(input.minSpend, "Minimal belanja", 0);

  const targetDishIds = [...new Set(input.targetDishIds)].sort();
  const targetCategoryIds = [...new Set(input.targetCategoryIds)].sort();
  const hasTargets = targetDishIds.length + targetCategoryIds.length > 0;
  const needsTargets = input.kind === "dish_discount" || input.kind === "special_price" || input.kind === "buy_x_get_y";
  if (needsTargets && !hasTargets) fail("Pilih minimal satu item atau kategori.");
  if (!needsTargets && hasTargets) fail("Promo ini tidak memakai pilihan item atau kategori.");
  if (![...targetDishIds, ...targetCategoryIds].every(isUuid)) fail("Item atau kategori tidak dikenal.");

  let { buyQty, getQty, rewardDishId } = input;
  if (input.kind === "buy_x_get_y") {
    if (!Number.isInteger(buyQty) || buyQty! < 1 || buyQty! > 20) fail("Jumlah beli antara 1 dan 20.");
    if (!Number.isInteger(getQty) || getQty! < 1 || getQty! > 20) fail("Jumlah dapat antara 1 dan 20.");
  } else {
    buyQty = null;
    getQty = null;
  }
  if (input.kind === "free_item" && !rewardDishId) fail("Pilih item yang digratiskan.");
  if (input.kind !== "free_item" && input.kind !== "buy_x_get_y") rewardDishId = null;
  if (rewardDishId !== null && !isUuid(rewardDishId)) fail("Item hadiah tidak dikenal.");

  if (input.startsOn !== null && !realDate(input.startsOn)) fail("Tanggal mulai tidak valid.");
  if (input.endsOn !== null && !realDate(input.endsOn)) fail("Tanggal selesai tidak valid.");
  if (input.startsOn && input.endsOn && input.startsOn > input.endsOn) fail("Tanggal selesai harus sama atau setelah tanggal mulai.");

  let daysOfWeek = input.daysOfWeek ? [...new Set(input.daysOfWeek)].sort() : null;
  if (daysOfWeek && !daysOfWeek.length) fail("Pilih minimal satu hari.");
  if (daysOfWeek && !daysOfWeek.every((d) => Number.isInteger(d) && d >= 1 && d <= 7)) fail("Hari tidak dikenal.");
  if (daysOfWeek?.length === 7) daysOfWeek = null;

  if ((input.timeStart === null) !== (input.timeEnd === null)) fail("Isi jam mulai dan jam selesai, atau kosongkan keduanya.");
  if (input.timeStart !== null && input.timeEnd !== null) {
    if (!TIME.test(input.timeStart) || !TIME.test(input.timeEnd)) fail("Jam ditulis JJ:MM.");
    if (input.timeStart >= input.timeEnd) fail("Jam selesai harus setelah jam mulai, di hari yang sama.");
  }

  let channels = input.channels ? [...new Set(input.channels)].sort() : null;
  if (channels && !channels.length) fail("Pilih minimal satu cara pesan.");
  if (channels && !channels.every((c) => (OWN_CHANNELS as readonly string[]).includes(c))) fail("Cara pesan tidak dikenal.");
  if (channels && channels.length === OWN_CHANNELS.length) channels = null;

  const storeIds = input.storeIds ? [...new Set(input.storeIds)].sort() : null;
  if (storeIds && !storeIds.length) fail("Pilih minimal satu toko.");
  if (storeIds && !storeIds.every(isUuid)) fail("Toko tidak dikenal.");

  for (const [value, label] of [[input.usageLimit, "Kuota"], [input.perCustomerLimit, "Batas per tamu"]] as const) {
    if (value !== null && (!Number.isInteger(value) || value < 1 || value > 1_000_000)) fail(`${label} harus angka bulat 1 sampai 1.000.000.`);
  }

  return { ...input, name, daysOfWeek, channels, storeIds, targetDishIds, targetCategoryIds, buyQty, getQty, rewardDishId };
}

/** `no_store`: every store it was limited to has been removed, so it runs nowhere. */
export type PromotionStatus = "active" | "scheduled" | "ended" | "off" | "no_store" | "needs_code";

/**
 * Where a promo stands today, by the dates its stores see in their own timezone (the same dates the
 * checkout checks): running at one store makes it active.
 */
export function promotionStatus(
  rule: Pick<PromotionRule, "isActive" | "startsOn" | "endsOn" | "voucherCode">,
  storeDates: readonly string[],
): PromotionStatus {
  if (!rule.isActive) return "off";
  // The same predicate as the engine's isLive: a code-only promo never applies on its own.
  if (rule.voucherCode) return "needs_code";
  if (!storeDates.length) return "no_store";
  if (storeDates.some((date) => (!rule.startsOn || date >= rule.startsOn) && (!rule.endsOn || date <= rule.endsOn))) return "active";
  return storeDates.every((date) => rule.endsOn !== null && date > rule.endsOn) ? "ended" : "scheduled";
}

export interface PromotionListItem {
  rule: PromotionRule;
  status: PromotionStatus;
  /** Orders that used it and were not cancelled or expired. */
  uses: number;
  /** What it took off those orders, in rupiah. */
  discounted: number;
}

/** The merchant's promos, newest first, with where each stands and how much it was used. */
export async function listPromotions(db: Db, merchantId: string, now: Date): Promise<PromotionListItem[]> {
  const [rules, stats, stores] = await Promise.all([
    loadPromotionRules(db, merchantId, { activeOnly: false }),
    db
      .selectFrom("order_discounts as d")
      .innerJoin("orders as o", "o.id", "d.order_id")
      .innerJoin("promotions as p", "p.id", "d.promotion_id")
      .select((eb) => ["d.promotion_id", eb.fn.count<string>(sql`distinct d.order_id`).as("uses"), eb.fn.sum<string>("d.amount").as("discounted")])
      .where("p.merchant_id", "=", merchantId)
      .where("o.merchant_id", "=", merchantId)
      .where("o.status", "not in", [...RELEASED_STATUSES])
      .groupBy("d.promotion_id")
      .execute(),
    db.selectFrom("stores").select(["id", "timezone"]).where("merchant_id", "=", merchantId).where("deleted_at", "is", null).execute(),
  ]);
  const dateAt = new Map(stores.map((s) => [s.id, localClock(now, s.timezone).date]));
  return rules.map((rule) => {
    const stat = stats.find((s) => s.promotion_id === rule.id);
    const dates = (rule.storeIds ?? stores.map((s) => s.id)).flatMap((id) => (dateAt.has(id) ? [dateAt.get(id)!] : []));
    return { rule, status: promotionStatus(rule, dates), uses: Number(stat?.uses ?? 0), discounted: Number(stat?.discounted ?? 0) };
  });
}

export interface PromotionOptions {
  stores: { id: string; name: string; timezone: string }[];
  categories: { id: string; name: string }[];
  dishes: { id: string; name: string; price: number }[];
}

/** What a promo can name: the merchant's stores, categories and dishes (not customizations). */
export async function promotionOptions(db: Db, merchantId: string): Promise<PromotionOptions> {
  const [stores, categories, dishes] = await Promise.all([
    db.selectFrom("stores").select(["id", "name", "timezone"]).where("merchant_id", "=", merchantId).where("deleted_at", "is", null).orderBy("name").execute(),
    db.selectFrom("categories").select(["id", "name"]).where("merchant_id", "=", merchantId).orderBy("sort_order").orderBy("name").execute(),
    db
      .selectFrom("dishes")
      .select(["id", "name", "base_price"])
      .where("merchant_id", "=", merchantId)
      .where("kind", "=", "item")
      .where("deleted_at", "is", null)
      .orderBy("name")
      .execute(),
  ]);
  return { stores, categories, dishes: dishes.map((d) => ({ id: d.id, name: d.name, price: Number(d.base_price) })) };
}

export async function getPromotion(db: Db, merchantId: string, id: string): Promise<PromotionRule | null> {
  if (!isUuid(id)) return null;
  return (await loadPromotionRules(db, merchantId, { activeOnly: false, ids: [id] }))[0] ?? null;
}

async function requireWholeMerchant(db: Db, actor: Actor) {
  if (await accessibleStoreIds(db, actor.merchantId, actor.membershipId)) {
    throw new PromotionConfigError("Akun Anda hanya mengelola toko tertentu, jadi tidak bisa mengubah promo untuk semua toko.");
  }
}

/** Every store, dish and category the promo names belongs to this merchant. */
async function checkOwnership(db: Db, merchantId: string, input: PromotionInput) {
  const dishIds = [...input.targetDishIds, ...(input.rewardDishId ? [input.rewardDishId] : [])];
  const [stores, dishes, categories] = await Promise.all([
    input.storeIds?.length
      ? db.selectFrom("stores").select("id").where("merchant_id", "=", merchantId).where("deleted_at", "is", null).where("id", "in", input.storeIds).execute()
      : [],
    dishIds.length
      ? db
          .selectFrom("dishes")
          .select("id")
          .where("merchant_id", "=", merchantId)
          .where("deleted_at", "is", null)
          .where("kind", "=", "item")
          .where("id", "in", dishIds)
          .execute()
      : [],
    input.targetCategoryIds.length
      ? db.selectFrom("categories").select("id").where("merchant_id", "=", merchantId).where("id", "in", input.targetCategoryIds).execute()
      : [],
  ]);
  if (stores.length !== (input.storeIds?.length ?? 0)) fail("Toko tidak ditemukan.");
  if (dishes.length !== new Set(dishIds).size) fail("Item menu tidak ditemukan.");
  if (categories.length !== input.targetCategoryIds.length) fail("Kategori tidak ditemukan.");
}

function columns(input: PromotionInput) {
  return {
    name: input.name,
    kind: input.kind,
    type: input.valueType,
    value: input.value,
    max_discount: input.maxDiscount,
    min_spend: input.minSpend,
    channels: input.channels ? [...input.channels] : null,
    starts_on: input.startsOn,
    ends_on: input.endsOn,
    days_of_week: input.daysOfWeek ? [...input.daysOfWeek] : null,
    time_start: input.timeStart,
    time_end: input.timeEnd,
    member_only: input.memberOnly,
    usage_limit: input.usageLimit,
    per_customer_limit: input.perCustomerLimit,
    buy_qty: input.buyQty,
    get_qty: input.getQty,
    reward_dish_id: input.rewardDishId,
    is_active: input.isActive,
  };
}

async function writeScope(trx: Transaction<DB>, merchantId: string, id: string, input: PromotionInput) {
  await trx.deleteFrom("promotion_stores").where("promotion_id", "=", id).execute();
  await trx.deleteFrom("promotion_targets").where("promotion_id", "=", id).where("merchant_id", "=", merchantId).execute();
  if (input.storeIds?.length) {
    await trx.insertInto("promotion_stores").values(input.storeIds.map((storeId) => ({ promotion_id: id, store_id: storeId }))).execute();
  }
  const targets = [
    ...input.targetDishIds.map((dishId) => ({ promotion_id: id, merchant_id: merchantId, dish_id: dishId, category_id: null as string | null })),
    ...input.targetCategoryIds.map((categoryId) => ({ promotion_id: id, merchant_id: merchantId, dish_id: null as string | null, category_id: categoryId })),
  ];
  if (targets.length) await trx.insertInto("promotion_targets").values(targets).execute();
}

export async function createPromotion(db: Kysely<DB>, actor: Actor, raw: PromotionInput): Promise<string> {
  const input = checkPromotionInput(raw);
  await requireWholeMerchant(db, actor);
  await checkOwnership(db, actor.merchantId, input);
  return db.transaction().execute(async (trx) => {
    const row = await trx
      .insertInto("promotions")
      .values({ merchant_id: actor.merchantId, ...columns(input) })
      .returning("id")
      .executeTakeFirstOrThrow();
    await writeScope(trx, actor.merchantId, row.id, input);
    await audit(trx, actor, "promotions", row.id, undefined, input);
    return row.id;
  });
}

/** Locks the promo row, the same lock checkout takes, so a change and an order never cross. */
async function lockPromotion(trx: Transaction<DB>, merchantId: string, id: string): Promise<PromotionRule> {
  if (!isUuid(id)) fail("Promo tidak ditemukan.");
  const row = await trx.selectFrom("promotions").select("id").where("merchant_id", "=", merchantId).where("id", "=", id).forUpdate().executeTakeFirst();
  if (!row) fail("Promo tidak ditemukan.");
  return (await getPromotion(trx, merchantId, id))!;
}

export async function updatePromotion(db: Kysely<DB>, actor: Actor, id: string, raw: PromotionInput): Promise<void> {
  const input = checkPromotionInput(raw);
  await requireWholeMerchant(db, actor);
  await checkOwnership(db, actor.merchantId, input);
  await db.transaction().execute(async (trx) => {
    const before = await lockPromotion(trx, actor.merchantId, id);
    await trx
      .updateTable("promotions")
      .set({ ...columns(input), updated_at: new Date() })
      .where("merchant_id", "=", actor.merchantId)
      .where("id", "=", id)
      .execute();
    await writeScope(trx, actor.merchantId, id, input);
    await audit(trx, actor, "promotions", id, before, input);
  });
}

/** Switches a promo on or off. Orders already placed keep their discount. */
export async function setPromotionActive(db: Kysely<DB>, actor: Actor, id: string, isActive: boolean): Promise<void> {
  await requireWholeMerchant(db, actor);
  await db.transaction().execute(async (trx) => {
    const before = await lockPromotion(trx, actor.merchantId, id);
    await trx
      .updateTable("promotions")
      .set({ is_active: isActive, updated_at: new Date() })
      .where("merchant_id", "=", actor.merchantId)
      .where("id", "=", id)
      .execute();
    await audit(trx, actor, "promotions", id, { isActive: before.isActive }, { isActive });
  });
}
