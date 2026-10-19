import "server-only";
import type { Kysely, Transaction } from "kysely";
import type { DB } from "@/server/db/types";
import { TILL_TYPES, takesMoneyAtTill } from "@/lib/payments/till";
import { audit, type Actor } from "@/server/menu/service";
import { accessibleStoreIds } from "@/server/stores/access";

/*
 * A store whose guests pay at the till takes cash there (#154). Setting a channel to "Bayar di
 * kasir" or open bill switches Tunai on as well, for the merchant and, when the store keeps its own
 * method list, for the store, so the owner does not have to find the second switch on Pembayaran.
 * Nothing is switched off here, and a channel that already pays at the till never switches Tunai back on.
 *
 * Switching a payment method on is payment configuration (ADR-024): only staff with `payment.config`
 * who are not limited to some stores may do it, as on Pembayaran (saveMerchantMethods). Anyone else
 * saving such a channel is refused when the till would have no way to take money, and otherwise the
 * channel is saved without touching the methods.
 */

const CASH = "cash_at_counter";

export class CounterCashError extends Error {}

export const COUNTER_CASH_REFUSED = "Toko ini belum bisa menerima bayar di kasir. Minta Owner mengaktifkan Tunai di Pembayaran dulu, lalu simpan lagi.";

/**
 * The stores, of those asked, whose till can take money right now: the merchant has Tunai or an EDC card
 * on (no gateway), and a store with its own method list has one of them on it for Counter. The same rule
 * Counter's payment check applies (`loadMethod` in src/server/counter/payments.ts). Read-only.
 */
export async function storesTakingCounterMoney(db: Kysely<DB> | Transaction<DB>, merchantId: string, storeIds: readonly string[]): Promise<Set<string>> {
  if (!storeIds.length) return new Set();
  const methods = await db
    .selectFrom("merchant_payment_methods as m")
    .innerJoin("payment_methods as p", "p.code", "m.payment_method_code")
    .select("m.id")
    .where("m.merchant_id", "=", merchantId)
    .where("m.is_enabled", "=", true)
    .where("m.integration_id", "is", null)
    .where("p.is_active", "=", true)
    .where("p.type", "in", [...TILL_TYPES])
    .execute();
  if (!methods.length) return new Set();
  const ids = new Set(methods.map((m) => m.id));
  const own = await db
    .selectFrom("store_payment_methods")
    .select(["store_id", "merchant_payment_method_id", "is_enabled", "sources"])
    .where("store_id", "in", [...storeIds])
    .execute();
  return new Set(
    storeIds.filter((storeId) => {
      const rows = own.filter((row) => row.store_id === storeId);
      // A store without rows of its own follows the merchant.
      // The merchant query above already keeps only Tunai and EDC methods, so every id here has a till type.
      return !rows.length || rows.some((row) => ids.has(row.merchant_payment_method_id) && takesMoneyAtTill({ isEnabled: row.is_enabled, type: "cash", sources: row.sources }));
    }),
  );
}

/** True when the store already takes a method Counter can use (Tunai or an EDC card, no gateway). */
async function tillTakesMoney(trx: Transaction<DB>, merchantId: string, storeId: string): Promise<boolean> {
  return (await storesTakingCounterMoney(trx, merchantId, [storeId])).has(storeId);
}

/**
 * Called inside the channel save, with the store locked, only when the save turns paying at the till
 * on. An edit to a channel that already pays there never comes here, so a Tunai the owner switched
 * off stays off. `mayConfigurePayments` is the actor's `payment.config`. Returns true when it
 * switched something on.
 */
export async function ensureCounterCash(trx: Transaction<DB>, actor: Actor, storeId: string, mayConfigurePayments: boolean): Promise<boolean> {
  const method = await trx
    .selectFrom("merchant_payment_methods")
    .select(["id", "is_enabled"])
    .where("merchant_id", "=", actor.merchantId)
    .where("payment_method_code", "=", CASH)
    .executeTakeFirst();
  const storeRows = await trx.selectFrom("store_payment_methods").select(["merchant_payment_method_id", "is_enabled", "sources"]).where("store_id", "=", storeId).execute();
  const needsOn = (row: (typeof storeRows)[number] | undefined) => !row || !row.is_enabled || (row.sources !== null && !row.sources.includes("console"));
  const storeRow = method ? storeRows.find((r) => r.merchant_payment_method_id === method.id) : undefined;
  if (method?.is_enabled && !(storeRows.length > 0 && needsOn(storeRow))) return false;

  if (!mayConfigurePayments || (await accessibleStoreIds(trx, actor.merchantId, actor.membershipId))) {
    if (await tillTakesMoney(trx, actor.merchantId, storeId)) return false;
    throw new CounterCashError(COUNTER_CASH_REFUSED);
  }

  // Two channel saves at once (two stores, two tabs) may both find no row. The upsert returns a row only
  // when it inserted it or switched it from off to on, so exactly one of them audits the change.
  const switched = await trx
    .insertInto("merchant_payment_methods")
    .values({ merchant_id: actor.merchantId, payment_method_code: CASH, is_enabled: true })
    .onConflict((oc) => oc.columns(["merchant_id", "payment_method_code"]).doUpdateSet({ is_enabled: true }).where("merchant_payment_methods.is_enabled", "=", false))
    .returning("id")
    .executeTakeFirst();
  const methodId =
    switched?.id ??
    (await trx.selectFrom("merchant_payment_methods").select("id").where("merchant_id", "=", actor.merchantId).where("payment_method_code", "=", CASH).executeTakeFirstOrThrow()).id;
  let changed = false;
  if (switched) {
    await audit(trx, actor, "merchant_payment_methods", methodId, method ?? null, { code: CASH, isEnabled: true, reason: "channel_pay_at_counter" });
    changed = true;
  }
  // A store without rows of its own follows the merchant; one with its own list needs Tunai on it.
  const row = storeRows.find((r) => r.merchant_payment_method_id === methodId);
  if (storeRows.length && needsOn(row)) {
    if (!row) {
      await trx.insertInto("store_payment_methods").values({ store_id: storeId, merchant_payment_method_id: methodId, is_enabled: true, sort_order: storeRows.length }).execute();
    } else {
      await trx
        .updateTable("store_payment_methods")
        .set({ is_enabled: true, ...(row.sources && !row.sources.includes("console") ? { sources: [...row.sources, "console"] } : {}) })
        .where("store_id", "=", storeId)
        .where("merchant_payment_method_id", "=", methodId)
        .execute();
    }
    // Same record id as saveStoreMethods (the store), with the method named and its row before.
    await audit(trx, actor, "store_payment_methods", storeId, row ?? null, { merchantPaymentMethodId: methodId, code: CASH, isEnabled: true, reason: "channel_pay_at_counter" });
    changed = true;
  }
  return changed;
}
