import "server-only";
import type { Kysely, Transaction } from "kysely";
import type { DB } from "@/server/db/types";
import { audit, type Actor } from "@/server/menu/service";
import { CHANNELS_NOT_OFFERED, guestPayChannels, mergePayChannels, payChannelProblem, type PayChannel, type PayChannelSetting } from "@/lib/payments/pay-channels";
import { accessibleStoreIds, lockStore } from "@/server/stores/access";
import { gatewayCanTake, isGatewayOn } from "./providers";
import { PaymentConfigError } from "./methods";

/*
 * Which payment channels a store offers guests and in what order (PAY-10a, issue #1274). Only QRIS
 * and Bayar di kasir exist since PAY-10; a virtual account and the wallets (PAY-13) follow the gateway. A card is built (PAY-14) but not offered: the owner does not use it in production (14 Nov 2026), so it stays "Belum tersedia".
 */

type Db = Kysely<DB> | Transaction<DB>;

/** The channels this merchant can really offer now. */
export async function availablePayChannels(db: Db, merchantId: string): Promise<Set<PayChannel>> {
  const available = new Set<PayChannel>(["pay_at_counter"]);
  const gateway = await isGatewayOn(db, merchantId);
  if (gateway && gatewayCanTake(gateway.providerCode, "qris")) available.add("qris");
  // Card is built (PAY-14) but kept off on purpose (owner, 14 Nov 2026): to offer it, empty CHANNELS_NOT_OFFERED.
  if (!CHANNELS_NOT_OFFERED.has("card") && gateway && gatewayCanTake(gateway.providerCode, "card")) available.add("card");
  // Midtrans Snap takes a virtual account and the wallets too (its own method list), so these follow the gateway, not only Servana Pay.
  if (gateway && gatewayCanTake(gateway.providerCode, "va_bca")) available.add("virtual_account");
  if (gateway && gatewayCanTake(gateway.providerCode, "dana")) available.add("ewallet");
  return available;
}

async function savedChannels(db: Db, merchantId: string, storeId: string) {
  const rows = await db
    .selectFrom("store_pay_channels as c")
    .innerJoin("stores as s", "s.id", "c.store_id")
    .select(["c.channel", "c.is_enabled", "c.sort_order"])
    .where("c.store_id", "=", storeId)
    .where("s.merchant_id", "=", merchantId)
    .execute();
  return rows.map((row) => ({ channel: row.channel as PayChannel, enabled: row.is_enabled, sortOrder: row.sort_order }));
}

/** The list a store saved in Studio, in order; empty when it never saved one (then guests get what they got before PAY-10). */
export async function savedPayChannelSettings(db: Db, merchantId: string, storeId: string): Promise<PayChannelSetting[]> {
  const rows = await savedChannels(db, merchantId, storeId);
  return rows.sort((a, b) => a.sortOrder - b.sortOrder).map(({ channel, enabled }) => ({ channel, enabled }));
}

/** A store's channels in the order Studio shows them (all five, on or off). */
export async function listStorePayChannels(db: Db, merchantId: string, storeId: string): Promise<PayChannelSetting[]> {
  const [saved, available] = await Promise.all([savedChannels(db, merchantId, storeId), availablePayChannels(db, merchantId)]);
  return mergePayChannels(saved, available);
}

/** The channels a guest picks from at this store, in order. Read again when a payment is created (R-PCG-05). */
export async function listGuestPayChannels(db: Db, merchantId: string, storeId: string): Promise<PayChannel[]> {
  const [list, available] = await Promise.all([listStorePayChannels(db, merchantId, storeId), availablePayChannels(db, merchantId)]);
  return guestPayChannels(list, available);
}

async function write(trx: Transaction<DB>, actor: Actor, storeId: string, list: readonly PayChannelSetting[], available: ReadonlySet<PayChannel>) {
  const problem = payChannelProblem(list, available);
  if (problem) throw new PaymentConfigError(problem);
  const before = await listStorePayChannels(trx, actor.merchantId, storeId);
  await trx.deleteFrom("store_pay_channels").where("store_id", "=", storeId).execute();
  await trx
    .insertInto("store_pay_channels")
    .values(list.map((item, index) => ({ store_id: storeId, channel: item.channel, is_enabled: item.enabled, sort_order: index })))
    .execute();
  await audit(trx, actor, "store_pay_channels", storeId, before, list);
}

/** Saves the whole list of one store: its order and which channels are on. */
export async function saveStorePayChannels(db: Kysely<DB>, actor: Actor, storeId: string, list: readonly PayChannelSetting[]): Promise<void> {
  await db.transaction().execute(async (trx) => {
    await lockStore(trx, actor, storeId);
    await write(trx, actor, storeId, list, await availablePayChannels(trx, actor.merchantId));
  });
}

/** Copies one store's list onto other stores of the merchant. Every target must be a store the actor manages. */
export async function copyStorePayChannels(db: Kysely<DB>, actor: Actor, fromStoreId: string, toStoreIds: readonly string[]): Promise<void> {
  const targets = [...new Set(toStoreIds)].filter((id) => id !== fromStoreId);
  if (!targets.length) throw new PaymentConfigError("Pilih toko tujuan.");
  await db.transaction().execute(async (trx) => {
    const allowed = await accessibleStoreIds(trx, actor.merchantId, actor.membershipId);
    const list = await listStorePayChannels(trx, actor.merchantId, fromStoreId);
    const available = await availablePayChannels(trx, actor.merchantId);
    for (const id of [...targets].sort()) {
      if (allowed && !allowed.has(id)) throw new PaymentConfigError("Toko tujuan tidak ditemukan.");
      await lockStore(trx, actor, id);
      await write(trx, actor, id, list, available);
    }
  });
}
