import "server-only";
import { sql, type Kysely, type Transaction } from "kysely";
import { printerError } from "@/lib/printing/errors";
import { revokeDeviceSessions } from "@/server/counter/auth";
import { resetDevicePairing } from "@/server/kds/screens";
import type { DB } from "@/server/db/types";
import { audit, type Actor } from "@/server/menu/service";
import { isUuid } from "@/server/menu/validation";
import { StoreAccessError, accessibleStoreIds, lockStore } from "./access";

/**
 * Servana Counter devices of one store, as Studio manages them: list, enable or disable, channels. A
 * device is paired in the app, not here (ADR-110); print stations are in `print-stations.ts`. Studio bumps
 * the store's config version so every device pulls a change.
 */

export class DeviceConfigError extends Error {}

type Db = Kysely<DB> | Transaction<DB>;

export const DEVICE_CHANNELS = ["dine_in", "takeaway"] as const;
export type DeviceChannel = (typeof DEVICE_CHANNELS)[number];

export interface StoreDevice {
  id: string;
  code: string;
  name: string;
  type: string;
  status: "pending" | "active" | "disabled";
  /** Null when the device takes every channel the store has on. */
  allowedChannels: DeviceChannel[] | null;
  lastSeenAt: Date | null;
  appVersion: string | null;
  /** Station ids the device prints for. */
  stationIds: string[];
}

export interface OpenPrintJob {
  id: string;
  stationName: string;
  kind: string;
  status: "failed" | "uncertain";
  attempts: number;
  error: { code: string; title: string; action: string } | null;
  createdAt: Date;
}

export async function checkStore(trx: Transaction<DB>, actor: Actor, storeId: string) {
  if (!isUuid(storeId)) throw new DeviceConfigError("Toko tidak ditemukan.");
  try {
    return await lockStore(trx, actor, storeId);
  } catch (error) {
    if (error instanceof StoreAccessError) throw new DeviceConfigError("Toko tidak ditemukan.");
    throw error;
  }
}

/** Same as Counter's bumpStoreVersion, from Studio: every device of the store pulls on its next sync. */
export async function bumpStoreVersion(trx: Transaction<DB>, actor: Actor, storeId: string) {
  await trx
    .insertInto("store_settings")
    .values({
      store_id: storeId,
      updated_by: actor.membershipId,
      updated_via: "web_admin",
    })
    .onConflict((oc) =>
      oc.column("store_id").doUpdateSet({
        version: sql`store_settings.version + 1`,
        updated_at: new Date(),
        updated_by: actor.membershipId,
        updated_via: "web_admin",
      }),
    )
    .execute();
}

// ---------------------------------------------------------------- reading

export async function storeVisible(db: Db, merchantId: string, membershipId: string | null, storeId: string) {
  if (!isUuid(storeId)) return false;
  const store = await db
    .selectFrom("stores")
    .select("id")
    .where("id", "=", storeId)
    .where("merchant_id", "=", merchantId)
    .where("deleted_at", "is", null)
    .executeTakeFirst();
  const allowed = await accessibleStoreIds(db, merchantId, membershipId);
  return Boolean(store) && (!allowed || allowed.has(storeId));
}

/** The store's devices, with the stations each one prints for. */
export async function listStoreDevices(db: Db, merchantId: string, membershipId: string | null, storeId: string): Promise<StoreDevice[]> {
  if (!(await storeVisible(db, merchantId, membershipId, storeId))) return [];
  const [rows, held] = await Promise.all([
    db
      .selectFrom("ordering_devices")
      .select(["id", "code", "name", "type", "status", "allowed_channels", "last_seen_at", "app_version"])
      .where("store_id", "=", storeId)
      .orderBy("status")
      .orderBy("name")
      .execute(),
    db
      .selectFrom("device_print_stations")
      .select(["device_id", "station_id"])
      .where("merchant_id", "=", merchantId)
      .where("store_id", "=", storeId)
      .execute(),
  ]);
  return rows.map((r) => ({
    id: r.id,
    code: r.code,
    name: r.name,
    type: r.type,
    status: r.status as StoreDevice["status"],
    allowedChannels: (r.allowed_channels as DeviceChannel[] | null) ?? null,
    lastSeenAt: r.last_seen_at ? new Date(r.last_seen_at) : null,
    appVersion: r.app_version,
    stationIds: held.filter((h) => h.device_id === r.id).map((h) => h.station_id),
  }));
}

/** Jobs a person has to look at: failed after retries, or uncertain whether they printed. Newest first. */
export async function listOpenPrintJobs(
  db: Db,
  merchantId: string,
  membershipId: string | null,
  storeId: string,
  limit = 20,
): Promise<OpenPrintJob[]> {
  if (!(await storeVisible(db, merchantId, membershipId, storeId))) return [];
  const rows = await db
    .selectFrom("print_jobs as j")
    .innerJoin("print_stations as st", "st.id", "j.station_id")
    .select(["j.id", "st.name as station_name", "j.type", "j.status", "j.attempts", "j.error_code", "j.created_at"])
    .where("j.store_id", "=", storeId)
    .where("st.merchant_id", "=", merchantId)
    .where("j.status", "in", ["failed", "uncertain"])
    .orderBy("j.created_at", "desc")
    .limit(limit)
    .execute();
  return rows.map((r) => {
    const info = r.error_code ? printerError(r.error_code) : null;
    return {
      id: r.id,
      stationName: r.station_name,
      kind: r.type,
      status: r.status as OpenPrintJob["status"],
      attempts: r.attempts,
      error: info ? { code: info.code, title: info.title, action: info.action } : null,
      createdAt: new Date(r.created_at),
    };
  });
}

async function lockDevice(trx: Transaction<DB>, actor: Actor, deviceId: string) {
  if (!isUuid(deviceId)) throw new DeviceConfigError("Perangkat tidak ditemukan.");
  const device = await trx
    .selectFrom("ordering_devices as d")
    .innerJoin("stores as s", "s.id", "d.store_id")
    .select(["d.id", "d.store_id", "d.status", "d.device_token_hash", "d.allowed_channels", "d.name"])
    .where("d.id", "=", deviceId)
    .where("s.merchant_id", "=", actor.merchantId)
    .executeTakeFirst();
  if (!device) throw new DeviceConfigError("Perangkat tidak ditemukan.");
  await checkStore(trx, actor, device.store_id);
  return device;
}

/** A new pairing code for a replaced KDS tablet; the old screen is signed out at once. */
export async function repairDevice(db: Kysely<DB>, actor: Actor, deviceId: string) {
  return db.transaction().execute(async (trx) => {
    const device = await lockDevice(trx, actor, deviceId);
    const result = await resetDevicePairing(trx, {
      merchantId: actor.merchantId,
      deviceId,
    });
    await audit(trx, actor, "ordering_devices", deviceId, { status: device.status }, { status: "pending", repaired: true });
    return result;
  });
}

/** Disabling signs the device out and refuses its token; enabling lets a paired device back in. */
export async function setDeviceEnabled(db: Kysely<DB>, actor: Actor, deviceId: string, enabled: boolean): Promise<void> {
  await db.transaction().execute(async (trx) => {
    const device = await lockDevice(trx, actor, deviceId);
    const status = enabled ? (device.device_token_hash ? "active" : "pending") : "disabled";
    if (status === device.status) return;
    await trx.updateTable("ordering_devices").set({ status }).where("id", "=", deviceId).execute();
    if (!enabled) await revokeDeviceSessions(trx, deviceId);
    await audit(trx, actor, "ordering_devices", deviceId, { status: device.status }, { status });
  });
}

/** Which channels the device takes orders for; every channel is stored as null so new ones follow the store. */
export async function setDeviceChannels(db: Kysely<DB>, actor: Actor, deviceId: string, channels: string[]): Promise<void> {
  const unique = [...new Set(channels)];
  if (!unique.length) throw new DeviceConfigError("Pilih minimal satu cara pesan untuk perangkat ini.");
  if (unique.some((c) => !(DEVICE_CHANNELS as readonly string[]).includes(c))) throw new DeviceConfigError("Cara pesan tidak dikenal.");
  const value = unique.length === DEVICE_CHANNELS.length ? null : unique.sort();
  await db.transaction().execute(async (trx) => {
    const device = await lockDevice(trx, actor, deviceId);
    await trx.updateTable("ordering_devices").set({ allowed_channels: value }).where("id", "=", deviceId).execute();
    await bumpStoreVersion(trx, actor, device.store_id);
    await audit(trx, actor, "ordering_devices", deviceId, { allowed_channels: device.allowed_channels }, { allowed_channels: value });
  });
}
