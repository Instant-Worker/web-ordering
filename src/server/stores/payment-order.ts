import "server-only";
import type { Kysely } from "kysely";
import type { DB } from "@/server/db/types";
import { audit, type Actor } from "@/server/menu/service";
import { offeredMethodCodes } from "@/lib/stores/method-order";
import { lockStore } from "./access";
import { OWN_CHANNELS, type OwnChannel } from "./config";

/*
 * The order Servana Order shows payment methods in, per store and channel (#122). Stored as method
 * codes on `store_channels.payment_method_order`; the guest loader and Studio sort with offeredMethodCodes.
 */

export class PaymentOrderError extends Error {}

export const METHOD_ORDER_MAX = 30;

export interface ChannelCheckoutOrder {
  channel: OwnChannel;
  /** Methods checkout offers on this channel, in the order it shows them. */
  codes: string[];
  /** Whether the store set its own order for this channel. */
  custom: boolean;
}

/**
 * For each given store of the merchant, every enabled channel's checkout order, worked out with the
 * same rule as Servana Order's loader (offeredMethodCodes). One query per table for all stores.
 */
export async function listCheckoutOrders(db: Kysely<DB>, merchantId: string, storeIds: readonly string[]): Promise<Map<string, ChannelCheckoutOrder[]>> {
  const result = new Map<string, ChannelCheckoutOrder[]>();
  if (!storeIds.length) return result;
  const [merchantRows, storeRows, channels] = await Promise.all([
    db
      .selectFrom("merchant_payment_methods as m")
      .innerJoin("payment_methods as p", "p.code", "m.payment_method_code")
      .select("m.payment_method_code as code")
      .where("m.merchant_id", "=", merchantId)
      .where("m.is_enabled", "=", true)
      .where("p.is_active", "=", true)
      .orderBy("p.code")
      .execute(),
    db
      .selectFrom("store_payment_methods as sp")
      .innerJoin("merchant_payment_methods as m", "m.id", "sp.merchant_payment_method_id")
      .select(["sp.store_id", "m.payment_method_code as code", "sp.is_enabled", "sp.channels"])
      .where("sp.store_id", "in", [...storeIds])
      .where("m.merchant_id", "=", merchantId)
      .orderBy("sp.sort_order")
      .execute(),
    db
      .selectFrom("store_channels as c")
      .innerJoin("stores as s", "s.id", "c.store_id")
      .select(["c.store_id", "c.channel", "c.payment_method_order"])
      .where("s.merchant_id", "=", merchantId)
      .where("c.store_id", "in", [...storeIds])
      .where("c.channel", "in", [...OWN_CHANNELS])
      .where("c.is_enabled", "=", true)
      .execute(),
  ]);
  const merchantCodes = merchantRows.map((row) => row.code);
  for (const storeId of storeIds) {
    const own = storeRows.filter((row) => row.store_id === storeId).map((row) => ({ code: row.code, isEnabled: row.is_enabled, channels: row.channels }));
    const list = OWN_CHANNELS.flatMap((channel): ChannelCheckoutOrder[] => {
      const row = channels.find((c) => c.store_id === storeId && c.channel === channel);
      if (!row) return [];
      const codes = offeredMethodCodes({ storeRows: own, merchantCodes, channel, order: row.payment_method_order });
      return [{ channel, codes, custom: row.payment_method_order !== null }];
    });
    result.set(storeId, list);
  }
  return result;
}

/**
 * Sets a channel's order at one store, or clears it with null so the default order applies again.
 * Only methods the catalog knows can be named; a method that stops being offered later is skipped
 * when read.
 */
export async function saveChannelMethodOrder(
  db: Kysely<DB>,
  actor: Actor,
  storeId: string,
  channel: string,
  codes: readonly string[] | null,
): Promise<void> {
  if (!(OWN_CHANNELS as readonly string[]).includes(channel)) throw new PaymentOrderError("Cara pesan tidak dikenal.");
  if (codes) {
    if (codes.length === 0 || codes.length > METHOD_ORDER_MAX) throw new PaymentOrderError("Urutan metode tidak terbaca. Muat ulang halaman.");
    if (new Set(codes).size !== codes.length) throw new PaymentOrderError("Satu metode hanya boleh muncul sekali di urutan.");
    const known = await db.selectFrom("payment_methods").select("code").where("code", "in", [...codes]).execute();
    if (known.length !== codes.length) throw new PaymentOrderError("Metode pembayaran tidak dikenal.");
  }
  await db.transaction().execute(async (trx) => {
    await lockStore(trx, actor, storeId);
    const before = await trx
      .selectFrom("store_channels")
      .select("payment_method_order")
      .where("store_id", "=", storeId)
      .where("channel", "=", channel)
      .executeTakeFirst();
    if (!before) throw new PaymentOrderError("Cara pesan ini belum ada di toko ini.");
    const order = codes ? [...codes] : null;
    await trx
      .updateTable("store_channels")
      .set({ payment_method_order: order })
      .where("store_id", "=", storeId)
      .where("channel", "=", channel)
      .execute();
    await audit(trx, actor, "store_channels", storeId, { channel, paymentMethodOrder: before.payment_method_order }, { channel, paymentMethodOrder: order });
  });
}
