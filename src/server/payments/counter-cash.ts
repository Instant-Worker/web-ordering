import "server-only";
import type { Transaction } from "kysely";
import type { DB } from "@/server/db/types";
import { audit, type Actor } from "@/server/menu/service";

/*
 * A store whose guests pay at the till takes cash there (#154). Setting a channel to "Bayar di
 * kasir" or open bill switches Tunai on as well, for the merchant and, when the store keeps its own
 * method list, for the store, so the owner does not have to find the second switch on Pembayaran.
 * Nothing is switched off here.
 */
export async function ensureCounterCash(trx: Transaction<DB>, actor: Actor, storeId: string): Promise<boolean> {
  let changed = false;
  const method = await trx
    .selectFrom("merchant_payment_methods")
    .select(["id", "is_enabled"])
    .where("merchant_id", "=", actor.merchantId)
    .where("payment_method_code", "=", "cash_at_counter")
    .executeTakeFirst();
  const methodId = method
    ? method.id
    : (
        await trx
          .insertInto("merchant_payment_methods")
          .values({ merchant_id: actor.merchantId, payment_method_code: "cash_at_counter", is_enabled: true })
          .returning("id")
          .executeTakeFirstOrThrow()
      ).id;
  if (!method || !method.is_enabled) {
    if (method) await trx.updateTable("merchant_payment_methods").set({ is_enabled: true }).where("id", "=", method.id).where("merchant_id", "=", actor.merchantId).execute();
    await audit(trx, actor, "merchant_payment_methods", methodId, method ?? null, { code: "cash_at_counter", isEnabled: true, reason: "channel_pay_at_counter" });
    changed = true;
  }
  // A store without rows of its own follows the merchant; one with its own list needs Tunai on it.
  const storeRows = await trx.selectFrom("store_payment_methods").select(["merchant_payment_method_id", "is_enabled", "sources"]).where("store_id", "=", storeId).execute();
  if (storeRows.length) {
    const row = storeRows.find((r) => r.merchant_payment_method_id === methodId);
    if (!row) {
      await trx.insertInto("store_payment_methods").values({ store_id: storeId, merchant_payment_method_id: methodId, is_enabled: true, sort_order: storeRows.length }).execute();
      changed = true;
    } else if (!row.is_enabled || (row.sources && !row.sources.includes("console"))) {
      await trx
        .updateTable("store_payment_methods")
        .set({ is_enabled: true, ...(row.sources && !row.sources.includes("console") ? { sources: [...row.sources, "console"] } : {}) })
        .where("store_id", "=", storeId)
        .where("merchant_payment_method_id", "=", methodId)
        .execute();
      changed = true;
    }
    if (changed) await audit(trx, actor, "store_payment_methods", storeId, null, { code: "cash_at_counter", isEnabled: true, reason: "channel_pay_at_counter" });
  }
  return changed;
}
