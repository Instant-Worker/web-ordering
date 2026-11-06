import "server-only";
import type { Kysely } from "kysely";
import type { DB } from "@/server/db/types";
import { dineInModeOf } from "@/lib/stores/channel-rules";

export interface StoreFacts {
  /** Opening hours are set; without them the store counts as always open. */
  hasHours: boolean;
  /** Servana Counter devices paired and active. */
  counters: number;
  /** Dine in takes orders by table QR. */
  tableQr: boolean;
}

/**
 * What the store list shows besides `listStores` (design cb-1), for the given stores of one merchant,
 * in three grouped queries however many stores there are.
 */
export async function storeFacts(db: Kysely<DB>, merchantId: string, storeIds: readonly string[]): Promise<Map<string, StoreFacts>> {
  const facts = new Map<string, StoreFacts>(storeIds.map((id) => [id, { hasHours: false, counters: 0, tableQr: false }]));
  if (!storeIds.length) return facts;
  const ids = [...storeIds];
  const [hours, devices, qr] = await Promise.all([
    db
      .selectFrom("store_hours as h")
      .innerJoin("stores as s", "s.id", "h.store_id")
      .select("h.store_id")
      .distinct()
      .where("s.merchant_id", "=", merchantId)
      .where("h.store_id", "in", ids)
      .where("h.channel", "is", null)
      .execute(),
    db
      .selectFrom("ordering_devices as d")
      .innerJoin("stores as s", "s.id", "d.store_id")
      .select((eb) => ["d.store_id", eb.fn.countAll<string>().as("n")])
      .where("s.merchant_id", "=", merchantId)
      .where("d.store_id", "in", ids)
      .where("d.type", "=", "console")
      .where("d.status", "=", "active")
      .groupBy("d.store_id")
      .execute(),
    db
      .selectFrom("store_channels as c")
      .innerJoin("stores as s", "s.id", "c.store_id")
      .select(["c.store_id", "c.dine_in_mode", "c.guest_ordering"])
      .where("s.merchant_id", "=", merchantId)
      .where("c.store_id", "in", ids)
      .where("c.channel", "=", "dine_in")
      .where("c.is_enabled", "=", true)
      .execute(),
  ]);
  for (const row of hours) facts.get(row.store_id)!.hasHours = true;
  for (const row of devices) facts.get(row.store_id)!.counters = Number(row.n);
  // The mode is read in code, by the one rule, so a row with no stored mode counts as table QR here too.
  // "Hanya di kasir" (guest_ordering off) keeps the copied mode, but guests are not given a table QR.
  for (const row of qr) if (row.guest_ordering && dineInModeOf(row.dine_in_mode) === "table_qr") facts.get(row.store_id)!.tableQr = true;
  return facts;
}
