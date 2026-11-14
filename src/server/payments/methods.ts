import "server-only";
import { TILL_TYPES, takesMoneyAtTill } from "@/lib/payments/till";
import { ownerChannelName, paymentTimingLabel } from "@/lib/stores/owner-words";
import type { Kysely, Transaction } from "kysely";
import type { DB } from "@/server/db/types";
import { audit, type Actor } from "@/server/menu/service";
import { PRICE_MAX_RUPIAH } from "@/server/menu/validation";
import { accessibleStoreIds, lockStore } from "@/server/stores/access";
import { OWN_CHANNELS, getStoreChannels, type OwnChannel } from "@/server/stores/config";
import { gatewayCanTake, isGatewayOn } from "./providers";
import { unformatNumber } from "@/lib/number-input";

/**
 * Which payment methods a merchant offers and, per store, on which channels. Fees and the gateway
 * account are the merchant's; a store with no rows of its own offers every method the merchant has on
 * (the rule `loadPaymentChannels` in the guest loader reads).
 */

export class PaymentConfigError extends Error {}

type Db = Kysely<DB> | Transaction<DB>;

export interface CatalogMethod {
  code: string;
  type: string;
  name: string;
}

export interface MerchantMethod {
  code: string;
  isEnabled: boolean;
  /** Percent with up to two decimals, as text so it never passes through a float. */
  feePercent: string;
  feeFixed: number;
  feeChargedToCustomer: boolean;
  hasGateway: boolean;
}

export interface StoreMethod {
  code: string;
  isEnabled: boolean;
  /** Null means every channel. */
  channels: OwnChannel[] | null;
  minAmount: number | null;
  maxAmount: number | null;
  /** Null or absent means every source; a list without "console" keeps the method off Counter. */
  sources?: string[] | null;
}

/** Methods Servana can offer: active in the catalog. Cash at the counter needs no gateway. */
export async function listCatalog(db: Db): Promise<CatalogMethod[]> {
  const rows = await db
    .selectFrom("payment_methods")
    .select(["code", "type", "display_name"])
    .where("is_active", "=", true)
    .orderBy("type")
    .orderBy("code")
    .execute();
  return rows.map((row) => ({ code: row.code, type: row.type, name: row.display_name }));
}

export async function getMerchantMethods(db: Db, merchantId: string): Promise<MerchantMethod[]> {
  const rows = await db
    .selectFrom("merchant_payment_methods")
    .select(["payment_method_code", "is_enabled", "fee_percent", "fee_fixed", "fee_charged_to_customer", "integration_id"])
    .where("merchant_id", "=", merchantId)
    .orderBy("payment_method_code")
    .execute();
  return rows.map((row) => ({
    code: row.payment_method_code,
    isEnabled: row.is_enabled,
    feePercent: normalisePercent(String(row.fee_percent)),
    feeFixed: Number(row.fee_fixed),
    feeChargedToCustomer: row.fee_charged_to_customer,
    hasGateway: row.integration_id !== null,
  }));
}

/** Null when the store follows the merchant's list. */
export async function getStoreMethods(db: Db, merchantId: string, storeId: string): Promise<StoreMethod[] | null> {
  const rows = await db
    .selectFrom("store_payment_methods as sp")
    .innerJoin("merchant_payment_methods as m", "m.id", "sp.merchant_payment_method_id")
    .select(["m.payment_method_code", "sp.is_enabled", "sp.channels", "sp.min_amount", "sp.max_amount", "sp.sources"])
    .where("sp.store_id", "=", storeId)
    .where("m.merchant_id", "=", merchantId)
    .orderBy("sp.sort_order")
    .orderBy("m.payment_method_code")
    .execute();
  if (!rows.length) return null;
  return rows.map((row) => ({
    code: row.payment_method_code,
    isEnabled: row.is_enabled,
    channels: row.channels ? (row.channels.filter((c) => (OWN_CHANNELS as readonly string[]).includes(c)) as OwnChannel[]) : null,
    minAmount: row.min_amount === null ? null : Number(row.min_amount),
    maxAmount: row.max_amount === null ? null : Number(row.max_amount),
    sources: row.sources,
  }));
}

const PERCENT = /^(\d{1,2})(?:[.,](\d{1,2}))?$/;
const FEE_PERCENT_MAX = 10;
export const FEE_FIXED_MAX = 100_000;

function normalisePercent(value: string): string {
  const [whole, fraction = ""] = value.split(".");
  const trimmed = fraction.replace(/0+$/, "");
  return trimmed ? `${Number(whole)}.${trimmed}` : String(Number(whole));
}

/** Reads a fee percent such as "0.7" or "1,5". Returns canonical text, never a float. */
export function parseFeePercent(raw: string): string {
  const input = raw.trim() || "0";
  const match = PERCENT.exec(input);
  if (!match) throw new PaymentConfigError("Biaya persen diisi angka, paling banyak dua angka di belakang koma.");
  const value = normalisePercent(`${match[1]}.${match[2] ?? "0"}`);
  const [whole, fraction = ""] = value.split(".");
  const hundredths = Number(whole) * 100 + Number(fraction.padEnd(2, "0"));
  if (hundredths > FEE_PERCENT_MAX * 100) throw new PaymentConfigError(`Biaya persen paling tinggi ${FEE_PERCENT_MAX}%.`);
  return value;
}

export function parseRupiahAmount(raw: string, label: string, max = PRICE_MAX_RUPIAH): number | null {
  const input = unformatNumber(raw);
  if (input === "") return null;
  if (!/^\d{1,12}$/.test(input)) throw new PaymentConfigError(`${label} diisi angka rupiah tanpa koma.`);
  const value = Number(input);
  if (value > max) throw new PaymentConfigError(`${label} terlalu besar.`);
  return value;
}

const isCash = (code: string) => code === "cash_at_counter";


/** Method types a guest can pay online with in the demo checkout (ADR-028): not cash, EDC or cards. */
const DEMO_ONLINE_TYPES = new Set(["qris", "ewallet", "va"]);

/** Which methods can pay an order paid first at this merchant, and the gateway that takes them. */
export interface PayFirstRule {
  accepts: (code: string) => boolean;
  /** The switched-on gateway's name, or null while checkout runs the demo. */
  gatewayName: string | null;
}

/**
 * With a gateway on (isGatewayOn: switched on, key saved and decryptable), only the methods it can take
 * pay an order paid first, as on the guest page and at checkout; without one, the demo takes any QRIS,
 * e-wallet or virtual account method.
 */
export async function payFirstRule(db: Db, merchantId: string): Promise<PayFirstRule> {
  const gateway = await isGatewayOn(db, merchantId);
  if (gateway) return { accepts: (code) => gatewayCanTake(gateway.providerCode, code), gatewayName: gateway.name };
  const types = new Map((await listCatalog(db)).map((m) => [m.code, m.type]));
  return { accepts: (code) => DEMO_ONLINE_TYPES.has(types.get(code) ?? ""), gatewayName: null };
}

/**
 * Checks that every enabled channel paid online at a store still has an online method it can use.
 * `methods` is what the store offers: its own list, or the merchant's enabled ones.
 */
async function checkStoreCoverage(db: Db, storeId: string, storeName: string, methods: StoreMethod[], rule: PayFirstRule): Promise<void> {
  const channels = await getStoreChannels(db, storeId);
  // A channel paid at the till (or on a table's bill) needs Tunai or an EDC card on, the methods Counter
  // can take (review 5566249844 of #201): without one the order reaches the kitchen and is never settled.
  const tillTypes = new Map((await listCatalog(db)).map((m) => [m.code, m.type]));
  const till = methods.some((m) => takesMoneyAtTill({ isEnabled: m.isEnabled, type: tillTypes.get(m.code), sources: m.sources }));
  // A till method that is on but kept off Counter by its sources (copied by "Salin dari cabang") is not
  // widened here; Pembayaran cannot show sources, so the refusal names the fix (review 5573832242 of #425).
  const keptOffTill = methods.some((m) => m.isEnabled && TILL_TYPES.has(tillTypes.get(m.code) ?? "") && m.sources && !m.sources.includes("console"));
  for (const channel of channels) {
    if (!channel.isEnabled) continue;
    // In the owner's words: "Nostro Tebet: QR meja diatur Open bill, …" (PM, 19 Okt 2026).
    const name = `${ownerChannelName(channel.channel, channel.dineInMode)} diatur ${paymentTimingLabel(channel.paymentTiming)}`;
    if ((channel.paymentTiming === "pay_at_counter" || channel.paymentTiming === "open_bill") && !till) {
      const fix = keptOffTill ? " Tunai atau EDC toko ini tidak dipakai di Kasir: pilih “Ikut semua toko” di Pembayaran toko ini, atau salin ulang dari cabang." : "";
      throw new PaymentConfigError(`${storeName}: ${name}, jadi butuh Tunai atau EDC yang aktif untuk menerima bayar di kasir.${fix}`);
    }
    if (channel.paymentTiming !== "pay_per_order") continue;
    const online = methods.some(
      (m) => m.isEnabled && rule.accepts(m.code) && (!m.channels || m.channels.includes(channel.channel)),
    );
    if (!online) {
      throw new PaymentConfigError(
        rule.gatewayName
          ? `${storeName}: ${name}, jadi butuh minimal satu metode yang bisa diproses ${rule.gatewayName}, misalnya QRIS atau virtual account.`
          : `${storeName}: ${name}, jadi butuh minimal satu metode online (QRIS, e-wallet atau VA).`,
      );
    }
  }
}

/** Checks every active store of the merchant against its current methods and gateway. */
export async function checkMerchantCoverage(db: Db, merchantId: string): Promise<void> {
  const merchant = await getMerchantMethods(db, merchantId);
  const rule = await payFirstRule(db, merchantId);
  const stores = await db
    .selectFrom("stores")
    .select(["id", "name"])
    .where("merchant_id", "=", merchantId)
    .where("deleted_at", "is", null)
    .where("is_active", "=", true)
    .execute();
  for (const store of stores) {
    const own = await getStoreMethods(db, merchantId, store.id);
    await checkStoreCoverage(db, store.id, store.name, offeredMethods(merchant, own), rule);
  }
}

/** Checks one store against what it offers now, after its channels or its own list changed elsewhere (a copy from another store). */
export async function checkStoreMethodsCoverage(db: Db, merchantId: string, store: { id: string; name: string }): Promise<void> {
  const merchant = await getMerchantMethods(db, merchantId);
  const own = await getStoreMethods(db, merchantId, store.id);
  await checkStoreCoverage(db, store.id, store.name, offeredMethods(merchant, own), await payFirstRule(db, merchantId));
}

/** A store's own list, less the methods the merchant has switched off, or the merchant's list. */
function offeredMethods(merchant: MerchantMethod[], own: StoreMethod[] | null): StoreMethod[] {
  if (!own) return merchantAsStore(merchant);
  const enabled = new Set(merchant.filter((m) => m.isEnabled).map((m) => m.code));
  return own.map((m) => ({ ...m, isEnabled: m.isEnabled && enabled.has(m.code) }));
}

function merchantAsStore(methods: MerchantMethod[]): StoreMethod[] {
  return methods.map((m) => ({ code: m.code, isEnabled: m.isEnabled, channels: null, minAmount: null, maxAmount: null }));
}

export interface MerchantMethodInput {
  code: string;
  isEnabled: boolean;
  feePercent: string;
  feeFixed: number;
  feeChargedToCustomer: boolean;
}

/** Sets which methods the merchant offers and their fees. A change that leaves a store without a way to pay online is refused. */
export async function saveMerchantMethods(db: Kysely<DB>, actor: Actor, inputs: MerchantMethodInput[]): Promise<void> {
  if (await accessibleStoreIds(db, actor.merchantId, actor.membershipId)) {
    throw new PaymentConfigError("Akun Anda hanya mengelola toko tertentu, jadi tidak bisa mengubah metode pembayaran semua toko.");
  }
  const catalog = new Map((await listCatalog(db)).map((m) => [m.code, m]));
  const seen = new Set<string>();
  for (const input of inputs) {
    if (!catalog.has(input.code) || seen.has(input.code)) throw new PaymentConfigError("Metode pembayaran tidak dikenal.");
    seen.add(input.code);
    if (!Number.isInteger(input.feeFixed) || input.feeFixed < 0 || input.feeFixed > FEE_FIXED_MAX) {
      throw new PaymentConfigError("Biaya tetap tidak valid.");
    }
    const percent = parseFeePercent(input.feePercent);
    if (isCash(input.code) && (input.feeFixed > 0 || Number(percent) > 0 || input.feeChargedToCustomer)) {
      throw new PaymentConfigError("Tunai di kasir tidak punya biaya.");
    }
  }

  await db.transaction().execute(async (trx) => {
    await trx.selectFrom("merchant_settings").select("merchant_id").where("merchant_id", "=", actor.merchantId).forUpdate().execute();
    const before = await getMerchantMethods(trx, actor.merchantId);
    // A method switched on after the gateway account was connected is taken by that gateway too, when it
    // can take it (ADR-034). Cash, EDC cards and methods the gateway cannot take stay unlinked.
    const gateway = await trx
      .selectFrom("integrations as i")
      .innerJoin("integration_providers as p", "p.code", "i.provider_code")
      .select(["i.id", "i.provider_code"])
      .where("i.merchant_id", "=", actor.merchantId)
      .where("i.store_id", "is", null)
      .where("p.category", "=", "payment")
      .executeTakeFirst();
    for (const input of inputs) {
      const values = {
        is_enabled: input.isEnabled,
        fee_percent: parseFeePercent(input.feePercent),
        fee_fixed: input.feeFixed,
        fee_charged_to_customer: input.feeChargedToCustomer,
        // The same rule on insert and update, so a saved row never keeps a link it should not have.
        integration_id: gateway && gatewayCanTake(gateway.provider_code, input.code) ? gateway.id : null,
      };
      const existing = before.find((m) => m.code === input.code);
      // A method never switched on needs no row, unless a fee was typed for it: that is kept for when it
      // is switched on, instead of being dropped after "Tersimpan" (#492).
      const typedFee = input.feeFixed > 0 || Number(values.fee_percent) > 0 || input.feeChargedToCustomer;
      if (!existing && !input.isEnabled && !typedFee) continue;
      await trx
        .insertInto("merchant_payment_methods")
        .values({ merchant_id: actor.merchantId, payment_method_code: input.code, ...values })
        .onConflict((oc) => oc.columns(["merchant_id", "payment_method_code"]).doUpdateSet(values))
        .execute();
    }
    const after = await getMerchantMethods(trx, actor.merchantId);
    if (!after.some((m) => m.isEnabled)) throw new PaymentConfigError("Aktifkan minimal satu metode pembayaran.");
    await checkMerchantCoverage(trx, actor.merchantId);
    await audit(trx, actor, "merchant_payment_methods", actor.merchantId, before, after);
  });
}

/**
 * Sets a store's own list, or clears it with null so the store follows the merchant again. Only methods
 * the merchant has switched on can be offered. A method given without `sources` keeps the sources its row
 * has now: Pembayaran's editor does not show them, so saving there must not widen a row limited by "Salin
 * dari cabang" back onto Counter (#411, review 5569292175 of #393).
 */
export async function saveStoreMethods(db: Kysely<DB>, actor: Actor, storeId: string, input: StoreMethod[] | null): Promise<void> {
  if (input) {
    const seen = new Set<string>();
    for (const m of input) {
      if (seen.has(m.code)) throw new PaymentConfigError("Metode pembayaran tidak dikenal.");
      seen.add(m.code);
      if (m.channels) {
        if (!m.channels.every((c) => (OWN_CHANNELS as readonly string[]).includes(c))) throw new PaymentConfigError("Cara pesan tidak dikenal.");
        if (m.channels.length === 0 && m.isEnabled) throw new PaymentConfigError("Pilih minimal satu cara pesan untuk metode yang aktif.");
      }
      if (m.minAmount !== null && m.maxAmount !== null && m.minAmount > m.maxAmount) {
        throw new PaymentConfigError("Batas bawah tidak boleh lebih besar dari batas atas.");
      }
    }
  }
  await db.transaction().execute(async (trx) => {
    const store = await lockStore(trx, actor, storeId);
    const merchant = await getMerchantMethods(trx, actor.merchantId);
    const byCode = new Map(merchant.map((m) => [m.code, m]));
    const before = await getStoreMethods(trx, actor.merchantId, storeId);
    const sourcesOf = new Map((before ?? []).map((m) => [m.code, m.sources ?? null]));
    const methods = input?.map((m) => (m.sources === undefined ? { ...m, sources: sourcesOf.get(m.code) ?? null } : m)) ?? null;
    const rule = await payFirstRule(trx, actor.merchantId);
    if (methods) {
      for (const m of methods) {
        if (!byCode.get(m.code)?.isEnabled) throw new PaymentConfigError("Aktifkan metode ini untuk semua toko dulu.");
      }
      await checkStoreCoverage(trx, storeId, store.name, methods, rule);
    } else {
      await checkStoreCoverage(trx, storeId, store.name, merchantAsStore(merchant), rule);
    }
    await trx.deleteFrom("store_payment_methods").where("store_id", "=", storeId).execute();
    if (methods?.length) {
      const idOf = new Map(
        (
          await trx
            .selectFrom("merchant_payment_methods")
            .select(["id", "payment_method_code"])
            .where("merchant_id", "=", actor.merchantId)
            .execute()
        ).map((row) => [row.payment_method_code, row.id]),
      );
      await trx
        .insertInto("store_payment_methods")
        .values(
          methods.map((m, index) => ({
            store_id: storeId,
            merchant_payment_method_id: idOf.get(m.code)!,
            is_enabled: m.isEnabled,
            channels: m.channels && m.channels.length < OWN_CHANNELS.length ? m.channels : null,
            min_amount: m.minAmount,
            max_amount: m.maxAmount,
            sources: m.sources ?? null,
            sort_order: index,
          })),
        )
        .execute();
    }
    await audit(trx, actor, "store_payment_methods", storeId, before, methods);
  });
}
