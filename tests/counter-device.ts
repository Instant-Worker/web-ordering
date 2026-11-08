import type { Kysely } from "kysely";
import { hashSessionToken, newSessionToken } from "@/server/auth/tokens";
import type { DB } from "@/server/db/types";

/**
 * A Counter device already paired to a store, with its token: what pairing inside the app (KSR-11, after
 * signing in) leaves behind. The pairing code from Studio is gone (ADR-110), so tests make the row
 * directly. Throws when the store is not the merchant's, as the real pairing will. The device holds the
 * store's Kasir station unless `cashier: false`, like the till a manager has just set up.
 */
export async function registerCounterDevice(
  db: Kysely<DB>,
  input: { merchantId: string; storeId: string; code: string; name: string; cashier?: boolean },
  now = new Date(),
): Promise<{ deviceId: string; deviceToken: string }> {
  const store = await db
    .selectFrom("stores")
    .select("id")
    .where("id", "=", input.storeId)
    .where("merchant_id", "=", input.merchantId)
    .where("deleted_at", "is", null)
    .executeTakeFirst();
  if (!store) throw new Error("Toko tidak ditemukan.");
  const deviceToken = newSessionToken();
  const device = await db
    .insertInto("ordering_devices")
    .values({
      store_id: input.storeId,
      type: "console",
      code: input.code,
      name: input.name,
      status: "active",
      device_token_hash: hashSessionToken(deviceToken),
      paired_at: now,
      last_seen_at: now,
    })
    .returning("id")
    .executeTakeFirstOrThrow();
  if (input.cashier !== false) {
    const kasir = await db
      .selectFrom("print_stations")
      .select("id")
      .where("store_id", "=", input.storeId)
      .where("is_cashier", "=", true)
      .where("is_active", "=", true)
      .executeTakeFirst();
    if (kasir) {
      await db
        .insertInto("device_print_stations")
        .values({ merchant_id: input.merchantId, store_id: input.storeId, device_id: device.id, station_id: kasir.id })
        .execute();
    }
  }
  return { deviceId: device.id, deviceToken };
}

/** Puts a device in front of the stations it prints for, as `PUT device/stations` does. */
export async function holdStations(db: Kysely<DB>, input: { merchantId: string; storeId: string; deviceId: string; stationIds: string[] }) {
  await db.deleteFrom("device_print_stations").where("device_id", "=", input.deviceId).execute();
  if (!input.stationIds.length) return;
  await db
    .insertInto("device_print_stations")
    .values(input.stationIds.map((stationId) => ({ merchant_id: input.merchantId, store_id: input.storeId, device_id: input.deviceId, station_id: stationId })))
    .execute();
}
