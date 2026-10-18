import "server-only";
import { sql, type Kysely, type Transaction } from "kysely";
import type { DB } from "@/server/db/types";
import { audit, type Actor } from "@/server/menu/service";
import { PRICE_MAX_RUPIAH, isUuid } from "@/server/menu/validation";
import { StoreAccessError, accessibleStoreIds, lockStore } from "@/server/stores/access";
import { OWN_CHANNELS, type OwnChannel } from "@/server/stores/config";

/**
 * Tax, service charge and other charges as `charge_rules` rows, which the pricing code evaluates in
 * `sequence` order. A merchant rule has no store; a store changes it with a row of the same `code` and
 * its own store id. The final total's rounding is `merchant_rounding`, again with an optional store row.
 */

export class ChargeConfigError extends Error {}

type Db = Kysely<DB> | Transaction<DB>;

export const CHARGE_TYPES = ["tax", "service", "packaging", "custom"] as const;
export type ChargeType = (typeof CHARGE_TYPES)[number];
export const CHARGE_BASES = ["subtotal", "after_discount", "running_total"] as const;
export type ChargeBase = (typeof CHARGE_BASES)[number];
export const ROUNDINGS = ["round", "floor", "ceil"] as const;
export type Rounding = (typeof ROUNDINGS)[number];
export const TOTAL_ROUNDINGS = ["none", "nearest_100", "down_100", "up_100"] as const;
export type TotalRounding = (typeof TOTAL_ROUNDINGS)[number];

export interface ChargeRule {
  id: string;
  storeId: string | null;
  type: ChargeType;
  code: string;
  name: string;
  sequence: number;
  base: ChargeBase;
  /** Percent as text (up to three decimals), or null for a fixed amount. */
  rate: string | null;
  fixedAmount: number | null;
  isInclusive: boolean;
  channels: OwnChannel[] | null;
  rounding: Rounding;
  isActive: boolean;
}

export interface ChargeInput {
  type: ChargeType;
  code: string;
  name: string;
  base: ChargeBase;
  rate: string | null;
  fixedAmount: number | null;
  isInclusive: boolean;
  channels: OwnChannel[] | null;
  rounding: Rounding;
  isActive: boolean;
}

const RATE = /^(\d{1,3})(?:[.,](\d{1,3}))?$/;

/** A percent as text without trailing zeros: "7.500" reads "7.5", "10.000" reads "10". */
export function canonicalRate(value: string): string {
  const [whole, fraction = ""] = value.split(".");
  const trimmed = fraction.replace(/0+$/, "");
  return trimmed ? `${Number(whole)}.${trimmed}` : String(Number(whole));
}

/** Reads a percent such as "10", "11" or "2,5" as text with at most three decimals, 0 to 100. */
export function parseRate(raw: string): string {
  const match = RATE.exec(raw.trim());
  if (!match) throw new ChargeConfigError("Persen diisi angka, paling banyak tiga angka di belakang koma.");
  const value = canonicalRate(`${match[1]}.${match[2] ?? "0"}`);
  const thousandths = Number(match[1]) * 1000 + Number((match[2] ?? "").padEnd(3, "0"));
  if (thousandths > 100_000) throw new ChargeConfigError("Persen paling tinggi 100.");
  return value;
}

const CODE = /^[a-z0-9_]{1,24}$/;

/** Checks a charge rule; throws ChargeConfigError with the first problem. Pure. */
export function checkChargeInput(input: ChargeInput): ChargeInput {
  if (!CHARGE_TYPES.includes(input.type)) throw new ChargeConfigError("Jenis biaya tidak dikenal.");
  if (!CODE.test(input.code)) throw new ChargeConfigError("Kode 1–24 huruf kecil, angka atau _ (misal pb1).");
  const name = input.name.trim().replace(/\s+/g, " ");
  if (!name || name.length > 60) throw new ChargeConfigError("Nama biaya 1–60 karakter.");
  if (!CHARGE_BASES.includes(input.base)) throw new ChargeConfigError("Dasar hitung tidak dikenal.");
  if (!ROUNDINGS.includes(input.rounding)) throw new ChargeConfigError("Pembulatan tidak dikenal.");
  if ((input.rate === null) === (input.fixedAmount === null)) throw new ChargeConfigError("Isi persen atau nominal tetap, salah satu.");
  const rate = input.rate === null ? null : parseRate(input.rate);
  if (input.fixedAmount !== null && (!Number.isInteger(input.fixedAmount) || input.fixedAmount < 0 || input.fixedAmount > PRICE_MAX_RUPIAH)) {
    throw new ChargeConfigError("Nominal tetap tidak valid.");
  }
  if (input.isInclusive && input.type !== "tax") throw new ChargeConfigError("Hanya pajak yang bisa sudah termasuk dalam harga.");
  if (input.isInclusive && rate === null) throw new ChargeConfigError("Pajak yang termasuk harga harus berupa persen.");
  if (input.channels) {
    if (!input.channels.length) throw new ChargeConfigError("Pilih minimal satu channel.");
    if (!input.channels.every((c) => (OWN_CHANNELS as readonly string[]).includes(c))) throw new ChargeConfigError("Channel tidak dikenal.");
  }
  const channels = input.channels && input.channels.length < OWN_CHANNELS.length ? [...new Set(input.channels)].sort() : null;
  return { ...input, name, rate, channels: channels as OwnChannel[] | null };
}

function toRule(row: {
  id: string;
  store_id: string | null;
  type: string;
  code: string;
  name: string;
  sequence: number;
  base: string;
  rate: string | null;
  fixed_amount: string | number | bigint | null;
  is_inclusive: boolean;
  channels: string[] | null;
  rounding: string;
  is_active: boolean;
}): ChargeRule {
  return {
    id: row.id,
    storeId: row.store_id,
    type: row.type as ChargeType,
    code: row.code,
    name: row.name,
    sequence: row.sequence,
    base: row.base as ChargeBase,
    rate: row.rate === null ? null : canonicalRate(String(row.rate)),
    fixedAmount: row.fixed_amount === null ? null : Number(row.fixed_amount),
    isInclusive: row.is_inclusive,
    channels: row.channels as OwnChannel[] | null,
    rounding: row.rounding as Rounding,
    isActive: row.is_active,
  };
}

const RULE_COLUMNS = [
  "id",
  "store_id",
  "type",
  "code",
  "name",
  "sequence",
  "base",
  "rate",
  "fixed_amount",
  "is_inclusive",
  "channels",
  "rounding",
  "is_active",
] as const;

/** Merchant rules in calculation order, and every store override. */
export async function listChargeRules(db: Db, merchantId: string): Promise<ChargeRule[]> {
  const rows = await db
    .selectFrom("charge_rules")
    .select(RULE_COLUMNS)
    .where("merchant_id", "=", merchantId)
    .orderBy("sequence")
    .orderBy("code")
    .execute();
  return rows.map(toRule);
}

/** The rules one store applies: its override where it has one, the merchant rule otherwise. */
export function effectiveRules(rules: readonly ChargeRule[], storeId: string): ChargeRule[] {
  const merchant = rules.filter((r) => r.storeId === null);
  const own = new Map(rules.filter((r) => r.storeId === storeId).map((r) => [r.code, r]));
  const result = merchant.map((r) => own.get(r.code) ?? r);
  for (const rule of own.values()) if (!merchant.some((r) => r.code === rule.code)) result.push(rule);
  return result.sort((a, b) => a.sequence - b.sequence || a.code.localeCompare(b.code));
}

function friendly(error: unknown): never {
  const pg = error as { code?: string; constraint?: string };
  if (pg.code === "23505" && pg.constraint === "charge_rules_uq") throw new ChargeConfigError("Kode biaya itu sudah dipakai.");
  throw error;
}

async function lockMerchantRules(trx: Transaction<DB>, merchantId: string) {
  await trx.selectFrom("merchant_settings").select("merchant_id").where("merchant_id", "=", merchantId).forUpdate().execute();
}

async function requireWholeMerchant(db: Db, actor: Actor) {
  if (await accessibleStoreIds(db, actor.merchantId, actor.membershipId)) {
    throw new ChargeConfigError("Akun Anda hanya mengelola toko tertentu, jadi tidak bisa mengubah biaya untuk semua toko.");
  }
}

async function findRule(trx: Db, merchantId: string, id: string): Promise<ChargeRule> {
  if (!isUuid(id)) throw new ChargeConfigError("Biaya tidak ditemukan.");
  const row = await trx.selectFrom("charge_rules").select(RULE_COLUMNS).where("merchant_id", "=", merchantId).where("id", "=", id).executeTakeFirst();
  if (!row) throw new ChargeConfigError("Biaya tidak ditemukan.");
  return toRule(row);
}

function values(input: ChargeInput) {
  return {
    type: input.type,
    code: input.code,
    name: input.name,
    base: input.base,
    rate: input.rate,
    fixed_amount: input.fixedAmount,
    is_inclusive: input.isInclusive,
    channels: input.channels,
    rounding: input.rounding,
    is_active: input.isActive,
  };
}

/** Adds a merchant rule at the end of the calculation order. */
export async function createChargeRule(db: Kysely<DB>, actor: Actor, raw: ChargeInput): Promise<string> {
  const input = checkChargeInput(raw);
  await requireWholeMerchant(db, actor);
  try {
    return await db.transaction().execute(async (trx) => {
      await lockMerchantRules(trx, actor.merchantId);
      const last = await trx
        .selectFrom("charge_rules")
        .select((eb) => eb.fn.max("sequence").as("max"))
        .where("merchant_id", "=", actor.merchantId)
        .where("store_id", "is", null)
        .executeTakeFirst();
      const row = await trx
        .insertInto("charge_rules")
        .values({ merchant_id: actor.merchantId, store_id: null, sequence: Number(last?.max ?? 0) + 10, ...values(input) })
        .returning("id")
        .executeTakeFirstOrThrow();
      await audit(trx, actor, "charge_rules", row.id, undefined, input);
      return row.id;
    });
  } catch (error) {
    if (error instanceof ChargeConfigError) throw error;
    friendly(error);
  }
}

/** Changes a merchant rule. Its code stays, because store overrides are keyed on it. */
export async function updateChargeRule(db: Kysely<DB>, actor: Actor, id: string, raw: ChargeInput): Promise<void> {
  await requireWholeMerchant(db, actor);
  await db.transaction().execute(async (trx) => {
    await lockMerchantRules(trx, actor.merchantId);
    const before = await findRule(trx, actor.merchantId, id);
    if (before.storeId) throw new ChargeConfigError("Biaya tidak ditemukan.");
    const input = checkChargeInput({ ...raw, code: before.code });
    await trx.updateTable("charge_rules").set(values(input)).where("id", "=", id).execute();
    await audit(trx, actor, "charge_rules", id, before, input);
  });
}

/**
 * Ids of the rows (of one merchant) that a past order's charge line points at. `order_charges.charge_rule_id`
 * has no ON DELETE action, so these rows can never be deleted (#138).
 */
async function rulesUsedByOrders(trx: Db, merchantId: string, ids: readonly string[]): Promise<Set<string>> {
  if (!ids.length) return new Set();
  const rows = await trx
    .selectFrom("charge_rules as cr")
    .select("cr.id")
    .where("cr.merchant_id", "=", merchantId)
    .where("cr.id", "in", [...ids])
    .where((eb) => eb.exists(eb.selectFrom("order_charges as oc").select("oc.id").whereRef("oc.charge_rule_id", "=", "cr.id")))
    .execute();
  return new Set(rows.map((r) => r.id));
}

/** A delete that lost a race with checkout (an order now points at the row) gets a message, not a 500. */
function friendlyDelete(error: unknown): never {
  const pg = error as { code?: string; constraint?: string };
  if (pg.code === "23503" && pg.constraint === "order_charges_charge_rule_id_fkey") {
    throw new ChargeConfigError("Biaya ini baru saja dipakai pesanan. Muat ulang halaman lalu coba lagi.");
  }
  throw error;
}

/**
 * Removes a merchant rule and every store's version of it. A row a past order was charged under is
 * kept and switched off instead, because the order's charge line points at it (#138); `kept` says so.
 */
export async function deleteChargeRule(db: Kysely<DB>, actor: Actor, id: string): Promise<{ kept: boolean }> {
  await requireWholeMerchant(db, actor);
  try {
    return await db.transaction().execute(async (trx) => {
      await lockMerchantRules(trx, actor.merchantId);
      const before = await findRule(trx, actor.merchantId, id);
      if (before.storeId) throw new ChargeConfigError("Biaya tidak ditemukan.");
      const versions = (await listChargeRules(trx, actor.merchantId)).filter((r) => r.code === before.code);
      const used = await rulesUsedByOrders(
        trx,
        actor.merchantId,
        versions.map((r) => r.id),
      );
      // A kept store version keeps its merchant rule too, so Studio still lists and manages it.
      if (used.size) used.add(id);
      const unused = versions.filter((r) => !used.has(r.id)).map((r) => r.id);
      // A kept store version is switched off too: an active store row would still charge at that store.
      if (used.size) await trx.updateTable("charge_rules").set({ is_active: false }).where("merchant_id", "=", actor.merchantId).where("id", "in", [...used]).execute();
      // Store versions go before the merchant row they belong to.
      if (unused.length) await trx.deleteFrom("charge_rules").where("merchant_id", "=", actor.merchantId).where("id", "in", unused).execute();
      const kept = used.size > 0;
      await audit(trx, actor, "charge_rules", id, before, kept ? { isActive: false, keptForOrders: true, keptIds: [...used] } : undefined);
      return { kept };
    });
  } catch (error) {
    if (error instanceof ChargeConfigError) throw error;
    friendlyDelete(error);
  }
}

/** Moves a merchant rule one place earlier or later in the calculation order; store versions move with it. */
export async function moveChargeRule(db: Kysely<DB>, actor: Actor, id: string, direction: "up" | "down"): Promise<void> {
  await requireWholeMerchant(db, actor);
  await db.transaction().execute(async (trx) => {
    await lockMerchantRules(trx, actor.merchantId);
    const rules = (await listChargeRules(trx, actor.merchantId)).filter((r) => r.storeId === null);
    const index = rules.findIndex((r) => r.id === id);
    if (index < 0) throw new ChargeConfigError("Biaya tidak ditemukan.");
    const target = direction === "up" ? index - 1 : index + 1;
    if (target < 0 || target >= rules.length) return;
    const order = [...rules];
    [order[index], order[target]] = [order[target], order[index]];
    // Renumber in steps of ten so the order is always strict, whatever it was before.
    for (const [position, rule] of order.entries()) {
      await trx
        .updateTable("charge_rules")
        .set({ sequence: (position + 1) * 10 })
        .where("merchant_id", "=", actor.merchantId)
        .where("code", "=", rule.code)
        .execute();
    }
    await audit(trx, actor, "charge_rules", id, { sequence: rules.map((r) => r.code) }, { sequence: order.map((r) => r.code) });
  });
}

/**
 * Gives one store its own version of a merchant rule (a different rate, off at this store, other
 * channels), or with null removes it so the store follows the merchant again. A store version a past
 * order was charged under cannot be deleted (#138): it is kept and set to charge exactly what the
 * merchant rule charges, the way copying a store's charges does (`src/server/stores/duplicate.ts`), and
 * `kept` says so. It then does not follow later changes to the merchant rule.
 */
export async function saveStoreChargeOverride(
  db: Kysely<DB>,
  actor: Actor,
  storeId: string,
  code: string,
  raw: Omit<ChargeInput, "code" | "type" | "base"> | null,
): Promise<{ kept: boolean }> {
  try {
    return await storeChargeOverride(db, actor, storeId, code, raw);
  } catch (error) {
    if (error instanceof ChargeConfigError) throw error;
    friendlyDelete(error);
  }
}

async function storeChargeOverride(
  db: Kysely<DB>,
  actor: Actor,
  storeId: string,
  code: string,
  raw: Omit<ChargeInput, "code" | "type" | "base"> | null,
): Promise<{ kept: boolean }> {
  return db.transaction().execute(async (trx) => {
    try {
      await lockStore(trx, actor, storeId);
    } catch (error) {
      if (error instanceof StoreAccessError) throw new ChargeConfigError("Toko tidak ditemukan.");
      throw error;
    }
    const rules = await listChargeRules(trx, actor.merchantId);
    const merchantRule = rules.find((r) => r.storeId === null && r.code === code);
    if (!merchantRule) throw new ChargeConfigError("Biaya tidak ditemukan.");
    const before = rules.find((r) => r.storeId === storeId && r.code === code) ?? null;
    let kept = false;
    if (raw === null) {
      kept = Boolean(before && (await rulesUsedByOrders(trx, actor.merchantId, [before.id])).size);
      if (kept) {
        const source = await trx
          .selectFrom("charge_rules")
          .select(["type", "name", "base", "rate", "fixed_amount", "is_inclusive", "channels", "exempt_tax_category_ids", "rounding", "is_active", "sequence"])
          .where("merchant_id", "=", actor.merchantId)
          .where("id", "=", merchantRule.id)
          .executeTakeFirstOrThrow();
        await trx.updateTable("charge_rules").set(source).where("merchant_id", "=", actor.merchantId).where("id", "=", before!.id).execute();
      } else {
        await trx.deleteFrom("charge_rules").where("merchant_id", "=", actor.merchantId).where("store_id", "=", storeId).where("code", "=", code).execute();
      }
    } else {
      // Type and base stay the merchant's, so a store changes the amount, not what the charge is.
      const input = checkChargeInput({ ...raw, code, type: merchantRule.type, base: merchantRule.base });
      const row = { ...values(input), sequence: merchantRule.sequence };
      await trx
        .insertInto("charge_rules")
        .values({ merchant_id: actor.merchantId, store_id: storeId, ...row })
        .onConflict((oc) => oc.expression(sqlConflictTarget).doUpdateSet(row))
        .execute();
    }
    await audit(trx, actor, "charge_rules", merchantRule.id, before, raw ? { storeId, ...raw } : kept ? { storeId, sameAsMerchant: true, keptForOrders: true } : null);
    return { kept };
  });
}

// charge_rules_uq is an expression index; ON CONFLICT has to name its exact expression list.
export const sqlConflictTarget = sql`merchant_id, code, coalesce(store_id, '00000000-0000-0000-0000-000000000000'::uuid)`;

// ---------------------------------------------------------------- rounding of the total

export async function getTotalRounding(db: Db, merchantId: string): Promise<{ merchant: TotalRounding; stores: Map<string, TotalRounding> }> {
  const rows = await db.selectFrom("merchant_rounding").select(["store_id", "mode"]).where("merchant_id", "=", merchantId).execute();
  const stores = new Map<string, TotalRounding>();
  let merchant: TotalRounding = "none";
  for (const row of rows) {
    if (row.store_id) stores.set(row.store_id, row.mode as TotalRounding);
    else merchant = row.mode as TotalRounding;
  }
  return { merchant, stores };
}

/** Sets the rounding of the final total for the merchant (storeId null) or one store; null clears a store's own. */
export async function saveTotalRounding(db: Kysely<DB>, actor: Actor, storeId: string | null, mode: TotalRounding | null): Promise<void> {
  if (mode !== null && !TOTAL_ROUNDINGS.includes(mode)) throw new ChargeConfigError("Pembulatan tidak dikenal.");
  if (storeId === null && mode === null) throw new ChargeConfigError("Pilih pembulatan untuk semua toko.");
  if (storeId === null) await requireWholeMerchant(db, actor);
  await db.transaction().execute(async (trx) => {
    if (storeId) {
      try {
        await lockStore(trx, actor, storeId);
      } catch (error) {
        if (error instanceof StoreAccessError) throw new ChargeConfigError("Toko tidak ditemukan.");
        throw error;
      }
    } else {
      await lockMerchantRules(trx, actor.merchantId);
    }
    const scope = trx.deleteFrom("merchant_rounding").where("merchant_id", "=", actor.merchantId);
    const before = await getTotalRounding(trx, actor.merchantId);
    await (storeId ? scope.where("store_id", "=", storeId) : scope.where("store_id", "is", null)).execute();
    if (mode) await trx.insertInto("merchant_rounding").values({ merchant_id: actor.merchantId, store_id: storeId, mode }).execute();
    await audit(
      trx,
      actor,
      "merchant_rounding",
      storeId ?? actor.merchantId,
      storeId ? (before.stores.get(storeId) ?? null) : before.merchant,
      mode,
    );
  });
}
