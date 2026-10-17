import "server-only";
import type { Transaction } from "kysely";
import type { DB } from "@/server/db/types";
import { audit, type Actor } from "@/server/menu/service";
import { accessibleStoreIds } from "@/server/stores/access";

/*
 * A channel paid at the cashier (#164): "Bayar di kasir", or an open bill settled at the cashier, sends
 * the order to the kitchen before anyone pays, so the till must be able to take the money. Counter takes
 * cash and card-present methods that do not go through a gateway (counter/payments.ts loadMethod). This
 * is the one place that keeps the two settings together: saving such a channel switches cash at the
 * counter on when the store has no way to take money at the till.
 */

const COUNTER_TYPES = ["cash", "card_present"];
const CASH = "cash_at_counter";

export class CounterMethodError extends Error {}

/** True when the store has at least one method Counter can take, on the merchant's list and on the store's own list if it has one. */
async function storeTakesCounterPayment(trx: Transaction<DB>, merchantId: string, storeId: string): Promise<{ merchant: boolean; store: boolean }> {
  const methods = await trx
    .selectFrom("merchant_payment_methods as m")
    .innerJoin("payment_methods as p", "p.code", "m.payment_method_code")
    .select(["m.id"])
    .where("m.merchant_id", "=", merchantId)
    .where("m.is_enabled", "=", true)
    .where("m.integration_id", "is", null)
    .where("p.is_active", "=", true)
    .where("p.type", "in", COUNTER_TYPES)
    .execute();
  if (!methods.length) return { merchant: false, store: false };
  const own = await trx
    .selectFrom("store_payment_methods")
    .select(["merchant_payment_method_id", "is_enabled", "sources"])
    .where("store_id", "=", storeId)
    .execute();
  // A store without its own list follows the merchant's.
  if (!own.length) return { merchant: true, store: true };
  const ids = new Set(methods.map((m) => m.id));
  return {
    merchant: true,
    store: own.some((row) => ids.has(row.merchant_payment_method_id) && row.is_enabled && (!row.sources || row.sources.includes("console"))),
  };
}

/**
 * Called inside the channel save, with the store locked. `mayConfigurePayments` is the actor's
 * `payment.config`: without it a missing method is refused with a message instead of switched on.
 * Returns true when it switched something on.
 */
export async function ensureCounterMethod(trx: Transaction<DB>, actor: Actor, storeId: string, mayConfigurePayments: boolean): Promise<boolean> {
  const has = await storeTakesCounterPayment(trx, actor.merchantId, storeId);
  if (has.merchant && has.store) return false;
  // As saveMerchantMethods: a staff member limited to some stores cannot change the merchant's methods.
  if (!mayConfigurePayments || (await accessibleStoreIds(trx, actor.merchantId, actor.membershipId))) {
    throw new CounterMethodError("Toko ini belum bisa menerima bayar di kasir. Minta Owner mengaktifkan Bayar di kasir di Pembayaran dulu, lalu simpan lagi.");
  }
  const catalog = await trx.selectFrom("payment_methods").select("code").where("code", "=", CASH).where("is_active", "=", true).executeTakeFirst();
  if (!catalog) throw new CounterMethodError("Metode Bayar di kasir tidak tersedia. Hubungi tim Servana.");

  const before = await trx
    .selectFrom("merchant_payment_methods")
    .select(["id", "is_enabled", "integration_id"])
    .where("merchant_id", "=", actor.merchantId)
    .where("payment_method_code", "=", CASH)
    .executeTakeFirst();
  // Cash never has a gateway or a fee (saveMerchantMethods refuses one).
  const values = { is_enabled: true, integration_id: null, fee_percent: "0", fee_fixed: 0, fee_charged_to_customer: false };
  const cash = await trx
    .insertInto("merchant_payment_methods")
    .values({ merchant_id: actor.merchantId, payment_method_code: CASH, ...values })
    .onConflict((oc) => oc.columns(["merchant_id", "payment_method_code"]).doUpdateSet(values))
    .returning("id")
    .executeTakeFirstOrThrow();
  if (!before?.is_enabled) {
    await audit(trx, actor, "merchant_payment_methods", actor.merchantId, before ?? null, { code: CASH, isEnabled: true, reason: "channel_pay_at_counter" });
  }

  // A store with its own list gets cash on it too, for every channel and source.
  const own = await trx.selectFrom("store_payment_methods").select(["merchant_payment_method_id", "is_enabled", "sources"]).where("store_id", "=", storeId).execute();
  if (own.length) {
    const row = own.find((r) => r.merchant_payment_method_id === cash.id) ?? null;
    const storeValues = { is_enabled: true, sources: null, channels: null };
    await trx
      .insertInto("store_payment_methods")
      .values({ store_id: storeId, merchant_payment_method_id: cash.id, ...storeValues })
      .onConflict((oc) => oc.columns(["store_id", "merchant_payment_method_id"]).doUpdateSet(storeValues))
      .execute();
    await audit(trx, actor, "store_payment_methods", storeId, row, { code: CASH, isEnabled: true, reason: "channel_pay_at_counter" });
  }
  return true;
}
