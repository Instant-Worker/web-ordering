import "server-only";
import { randomUUID } from "node:crypto";
import { sql, type Kysely, type Transaction } from "kysely";
import { DRIVER_CONNECTIONS, PRINTER_DRIVERS, isDriverConnection, type PrinterConnection, type PrinterDriver } from "@/lib/printing/bridge";
import { printerError } from "@/lib/printing/errors";
import { registerCounterDevice, resetDevicePairing, revokeDeviceSessions } from "@/server/counter/auth";
import type { DB } from "@/server/db/types";
import { audit, type Actor } from "@/server/menu/service";
import { isUuid } from "@/server/menu/validation";
import { StoreAccessError, accessibleStoreIds, lockStore } from "./access";

/**
 * Servana Counter devices and printers of one store, as Studio manages them. The tables and rules are
 * Counter's (ADR-017, ADR-022); Studio writes the same columns with the same checks, and bumps the store's
 * config version so every device pulls the change.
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
  /** The code a new tablet types to pair; shown while the device waits and the code is still valid. */
  pairingCode: string | null;
  pairingExpiresAt: Date | null;
}

export interface StorePrinter {
  id: string;
  name: string;
  role: "receipt" | "kitchen" | "label";
  driver: PrinterDriver;
  connection: PrinterConnection;
  address: string | null;
  paperWidthMm: 58 | 80;
  copies: number;
  isActive: boolean;
  opensDrawer: boolean;
  deviceId: string | null;
  routes: { categoryIds: string[]; dishIds: string[] };
}

export interface OpenPrintJob {
  id: string;
  printerName: string;
  kind: string;
  status: "failed" | "uncertain";
  attempts: number;
  error: { code: string; title: string; action: string } | null;
  createdAt: Date;
}

async function checkStore(trx: Transaction<DB>, actor: Actor, storeId: string) {
  if (!isUuid(storeId)) throw new DeviceConfigError("Toko tidak ditemukan.");
  try {
    return await lockStore(trx, actor, storeId);
  } catch (error) {
    if (error instanceof StoreAccessError) throw new DeviceConfigError("Toko tidak ditemukan.");
    throw error;
  }
}

/** Same as Counter's bumpStoreVersion, from Studio: every device of the store pulls on its next sync. */
async function bumpStoreVersion(trx: Transaction<DB>, actor: Actor, storeId: string) {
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

async function storeVisible(db: Db, merchantId: string, membershipId: string | null, storeId: string) {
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

export async function listStoreDevices(
  db: Db,
  merchantId: string,
  membershipId: string | null,
  storeId: string,
  now = new Date(),
): Promise<StoreDevice[]> {
  if (!(await storeVisible(db, merchantId, membershipId, storeId))) return [];
  const rows = await db
    .selectFrom("ordering_devices")
    .select([
      "id",
      "code",
      "name",
      "type",
      "status",
      "allowed_channels",
      "last_seen_at",
      "app_version",
      "pairing_code",
      "pairing_expires_at",
    ])
    .where("store_id", "=", storeId)
    .orderBy("status")
    .orderBy("name")
    .execute();
  return rows.map((r) => ({
    id: r.id,
    code: r.code,
    name: r.name,
    type: r.type,
    status: r.status as StoreDevice["status"],
    allowedChannels: (r.allowed_channels as DeviceChannel[] | null) ?? null,
    lastSeenAt: r.last_seen_at ? new Date(r.last_seen_at) : null,
    appVersion: r.app_version,
    pairingCode:
      r.status === "pending" && r.pairing_code && r.pairing_expires_at && new Date(r.pairing_expires_at) > now ? r.pairing_code : null,
    pairingExpiresAt: r.status === "pending" && r.pairing_expires_at ? new Date(r.pairing_expires_at) : null,
  }));
}

export async function listStorePrinters(db: Db, merchantId: string, membershipId: string | null, storeId: string): Promise<StorePrinter[]> {
  if (!(await storeVisible(db, merchantId, membershipId, storeId))) return [];
  const [printers, routes] = await Promise.all([
    db
      .selectFrom("printers")
      .select([
        "id",
        "name",
        "role",
        "driver",
        "connection",
        "address",
        "paper_width_mm",
        "device_id",
        "copies",
        "is_active",
        "opens_drawer",
      ])
      .where("store_id", "=", storeId)
      .orderBy("is_active", "desc")
      .orderBy(sql`case role when 'receipt' then 0 when 'kitchen' then 1 else 2 end`)
      .orderBy("name")
      .execute(),
    db
      .selectFrom("print_routes as r")
      .innerJoin("printers as p", "p.id", "r.printer_id")
      .select(["r.printer_id", "r.category_id", "r.dish_id"])
      .where("p.store_id", "=", storeId)
      .execute(),
  ]);
  return printers.map((p) => ({
    id: p.id,
    name: p.name,
    role: p.role as StorePrinter["role"],
    driver: p.driver as PrinterDriver,
    connection: p.connection as PrinterConnection,
    address: p.address,
    paperWidthMm: p.paper_width_mm as 58 | 80,
    copies: p.copies,
    isActive: p.is_active,
    opensDrawer: p.opens_drawer,
    deviceId: p.device_id,
    routes: {
      categoryIds: routes.filter((r) => r.printer_id === p.id && r.category_id).map((r) => r.category_id!),
      dishIds: routes.filter((r) => r.printer_id === p.id && r.dish_id).map((r) => r.dish_id!),
    },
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
    .innerJoin("printers as p", "p.id", "j.printer_id")
    .select(["j.id", "p.name as printer_name", "j.type", "j.status", "j.attempts", "j.error_code", "j.created_at"])
    .where("j.store_id", "=", storeId)
    .where("j.status", "in", ["failed", "uncertain"])
    .orderBy("j.created_at", "desc")
    .limit(limit)
    .execute();
  return rows.map((r) => {
    const info = r.error_code ? printerError(r.error_code) : null;
    return {
      id: r.id,
      printerName: r.printer_name,
      kind: r.type,
      status: r.status as OpenPrintJob["status"],
      attempts: r.attempts,
      error: info ? { code: info.code, title: info.title, action: info.action } : null,
      createdAt: new Date(r.created_at),
    };
  });
}

/** Counts for the store page's link; the store was already checked by the caller. */
export async function countStoreHardware(db: Db, storeId: string): Promise<{ total: number; active: number; printers: number }> {
  const [devices, printers] = await Promise.all([
    db
      .selectFrom("ordering_devices")
      .select((eb) => [eb.fn.countAll<string>().as("total"), eb.fn.count<string>("id").filterWhere("status", "=", "active").as("active")])
      .where("store_id", "=", storeId)
      .executeTakeFirstOrThrow(),
    db
      .selectFrom("printers")
      .select((eb) => eb.fn.countAll<string>().as("n"))
      .where("store_id", "=", storeId)
      .where("is_active", "=", true)
      .executeTakeFirstOrThrow(),
  ]);
  return { total: Number(devices.total), active: Number(devices.active), printers: Number(printers.n) };
}

export interface RouteCategory {
  id: string;
  name: string;
  dishes: { id: string; name: string }[];
}

/** The merchant's categories with their live dishes, for choosing what a kitchen printer prints. */
export async function listRouteChoices(db: Db, merchantId: string): Promise<RouteCategory[]> {
  const [categories, links] = await Promise.all([
    db
      .selectFrom("categories")
      .select(["id", "name"])
      .where("merchant_id", "=", merchantId)
      .orderBy("sort_order")
      .orderBy("name")
      .execute(),
    db
      .selectFrom("category_dishes as cd")
      .innerJoin("dishes as d", "d.id", "cd.dish_id")
      .select(["cd.category_id", "d.id", "d.name"])
      .where("d.merchant_id", "=", merchantId)
      .where("d.deleted_at", "is", null)
      .orderBy("cd.sort_order")
      .orderBy("d.name")
      .execute(),
  ]);
  return categories.map((c) => ({
    id: c.id,
    name: c.name,
    dishes: links.filter((l) => l.category_id === c.id).map((l) => ({ id: l.id, name: l.name })),
  }));
}

// ---------------------------------------------------------------- devices

const DEVICE_CODE = /^[A-Z0-9-]{2,20}$/;

export interface NewDeviceInput {
  storeId: string;
  name: string;
  code: string;
}

export function parseNewDevice(form: { storeId?: string; name?: string; code?: string }): NewDeviceInput {
  const name = (form.name ?? "").trim().replace(/\s+/g, " ");
  const code = (form.code ?? "").trim().toUpperCase().replace(/\s+/g, "-");
  if (!name || name.length > 60) throw new DeviceConfigError("Isi nama perangkat, paling panjang 60 karakter.");
  if (!DEVICE_CODE.test(code)) throw new DeviceConfigError("Kode perangkat 2–20 huruf, angka atau tanda minus, misalnya KASIR-1.");
  return { storeId: form.storeId ?? "", name, code };
}

/** Adds a Counter device and returns its one-time pairing code, shown once in Studio. */
export async function addDevice(db: Kysely<DB>, actor: Actor, input: NewDeviceInput) {
  return db.transaction().execute(async (trx) => {
    await checkStore(trx, actor, input.storeId);
    const taken = await trx
      .selectFrom("ordering_devices")
      .select("id")
      .where("store_id", "=", input.storeId)
      .where("code", "=", input.code)
      .executeTakeFirst();
    if (taken) throw new DeviceConfigError(`Kode ${input.code} sudah dipakai perangkat lain di toko ini.`);
    const result = await registerCounterDevice(trx, {
      merchantId: actor.merchantId,
      storeId: input.storeId,
      code: input.code,
      name: input.name,
    });
    await audit(trx, actor, "ordering_devices", result.deviceId, undefined, {
      store_id: input.storeId,
      code: input.code,
      name: input.name,
    });
    return result;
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

/** A new pairing code for a replaced tablet; the old device is signed out at once. */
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
  if (!unique.length) throw new DeviceConfigError("Pilih minimal satu channel untuk perangkat ini.");
  if (unique.some((c) => !(DEVICE_CHANNELS as readonly string[]).includes(c))) throw new DeviceConfigError("Channel tidak dikenal.");
  const value = unique.length === DEVICE_CHANNELS.length ? null : unique.sort();
  await db.transaction().execute(async (trx) => {
    const device = await lockDevice(trx, actor, deviceId);
    await trx.updateTable("ordering_devices").set({ allowed_channels: value }).where("id", "=", deviceId).execute();
    await bumpStoreVersion(trx, actor, device.store_id);
    await audit(trx, actor, "ordering_devices", deviceId, { allowed_channels: device.allowed_channels }, { allowed_channels: value });
  });
}

// ---------------------------------------------------------------- printers

export interface PrinterInput {
  id: string | null;
  storeId: string;
  name: string;
  role: StorePrinter["role"];
  driver: PrinterDriver;
  connection: PrinterConnection;
  address: string | null;
  paperWidthMm: 58 | 80;
  copies: number;
  isActive: boolean;
  opensDrawer: boolean;
  deviceId: string | null;
}

const MAC = /^([0-9A-F]{2}:){5}[0-9A-F]{2}$/;
const HOST_PORT = /^[A-Za-z0-9.-]{1,63}(:[0-9]{1,5})?$/;

export function parsePrinterInput(form: Record<string, string | undefined>): PrinterInput {
  const name = (form.name ?? "").trim().replace(/\s+/g, " ");
  if (!name || name.length > 60) throw new DeviceConfigError("Isi nama printer, paling panjang 60 karakter.");
  const role = form.role as StorePrinter["role"];
  if (!["receipt", "kitchen", "label"].includes(role)) throw new DeviceConfigError("Pilih fungsi printer.");
  const driver = form.driver as PrinterDriver;
  if (!(PRINTER_DRIVERS as readonly string[]).includes(driver)) throw new DeviceConfigError("Pilih merek atau jenis printer.");
  const connection = form.connection ?? "";
  if (!isDriverConnection(driver, connection)) {
    throw new DeviceConfigError(
      `Printer ini tersambung lewat ${DRIVER_CONNECTIONS[driver].map((c) => CONNECTION_NAMES[c]).join(" atau ")}.`,
    );
  }
  let address = (form.address ?? "").trim() || null;
  if (connection === "bluetooth") {
    address = address?.toUpperCase().replace(/-/g, ":") ?? null;
    if (!address || !MAC.test(address)) throw new DeviceConfigError("Alamat Bluetooth seperti 00:11:22:AA:BB:CC.");
  } else if (connection === "lan") {
    if (!address || !HOST_PORT.test(address)) throw new DeviceConfigError("Alamat printer LAN seperti 192.168.1.50:9100.");
    const port = Number(address.split(":")[1] ?? 9100);
    if (port < 1 || port > 65535) throw new DeviceConfigError("Port printer harus antara 1 dan 65535.");
  } else if (connection !== "usb") {
    address = null;
  }
  if (address && address.length > 100) throw new DeviceConfigError("Alamat printer terlalu panjang.");
  const paper = Number(form.paperWidthMm);
  if (paper !== 58 && paper !== 80) throw new DeviceConfigError("Lebar kertas 58 atau 80 mm.");
  const copies = Number(form.copies ?? 1);
  if (!Number.isInteger(copies) || copies < 1 || copies > 5) throw new DeviceConfigError("Jumlah salinan 1 sampai 5.");
  const opensDrawer = form.opensDrawer === "true" || form.opensDrawer === "on";
  if (opensDrawer && role !== "receipt") throw new DeviceConfigError("Laci kas hanya tersambung ke printer struk.");
  const deviceId = form.deviceId || null;
  if (connection !== "lan" && !deviceId) {
    throw new DeviceConfigError("Printer Bluetooth, USB dan bawaan dipakai lewat satu perangkat kasir. Pilih perangkatnya.");
  }
  return {
    id: form.id || null,
    storeId: form.storeId ?? "",
    name,
    role,
    driver,
    connection,
    address,
    paperWidthMm: paper,
    copies,
    isActive: form.isActive !== "false",
    opensDrawer,
    deviceId,
  };
}

export const CONNECTION_NAMES: Record<PrinterConnection, string> = {
  bluetooth: "Bluetooth",
  lan: "LAN/Wi-Fi",
  usb: "USB",
  sunmi_builtin: "printer bawaan Sunmi",
  imin_builtin: "printer bawaan iMin",
};

export async function savePrinter(db: Kysely<DB>, actor: Actor, input: PrinterInput): Promise<string> {
  return db.transaction().execute(async (trx) => {
    await checkStore(trx, actor, input.storeId);
    if (input.deviceId) {
      const device = await trx
        .selectFrom("ordering_devices")
        .select(["id", "status"])
        .where("id", "=", input.deviceId)
        .where("store_id", "=", input.storeId)
        .executeTakeFirst();
      if (!device) throw new DeviceConfigError("Perangkat tidak ditemukan di toko ini.");
      if (device.status === "disabled") throw new DeviceConfigError("Perangkat itu dinonaktifkan. Pilih perangkat lain.");
    }
    const values = {
      name: input.name,
      role: input.role,
      driver: input.driver,
      connection: input.connection,
      address: input.address,
      paper_width_mm: input.paperWidthMm,
      copies: input.copies,
      is_active: input.isActive,
      opens_drawer: input.opensDrawer,
      // A LAN printer can be driven by any device of the store unless one is chosen.
      device_id: input.deviceId,
    };
    let id = input.id;
    if (id) {
      if (!isUuid(id)) throw new DeviceConfigError("Printer tidak ditemukan.");
      const existing = await trx
        .selectFrom("printers")
        .selectAll()
        .where("id", "=", id)
        .where("store_id", "=", input.storeId)
        .forUpdate()
        .executeTakeFirst();
      if (!existing) throw new DeviceConfigError("Printer tidak ditemukan.");
      await trx.updateTable("printers").set(values).where("id", "=", id).execute();
      if (existing.role === "kitchen" && input.role !== "kitchen")
        await trx.deleteFrom("print_routes").where("printer_id", "=", id).execute();
      const old = Object.fromEntries(Object.keys(values).map((k) => [k, existing[k as keyof typeof existing]]));
      await audit(trx, actor, "printers", id, old, values);
    } else {
      id = randomUUID();
      await trx
        .insertInto("printers")
        .values({ id, store_id: input.storeId, ...values })
        .execute();
      await audit(trx, actor, "printers", id, undefined, values);
    }
    await bumpStoreVersion(trx, actor, input.storeId);
    return id;
  });
}

/**
 * Removes a printer that never printed; one with print history is switched off instead, because its jobs
 * stay in the records. Returns what happened.
 */
export async function removePrinter(db: Kysely<DB>, actor: Actor, storeId: string, printerId: string): Promise<"deleted" | "deactivated"> {
  return db.transaction().execute(async (trx) => {
    await checkStore(trx, actor, storeId);
    if (!isUuid(printerId)) throw new DeviceConfigError("Printer tidak ditemukan.");
    const printer = await trx
      .selectFrom("printers")
      .selectAll()
      .where("id", "=", printerId)
      .where("store_id", "=", storeId)
      .forUpdate()
      .executeTakeFirst();
    if (!printer) throw new DeviceConfigError("Printer tidak ditemukan.");
    const used = await trx.selectFrom("print_jobs").select("id").where("printer_id", "=", printerId).limit(1).executeTakeFirst();
    let outcome: "deleted" | "deactivated";
    if (used) {
      await trx.updateTable("printers").set({ is_active: false }).where("id", "=", printerId).execute();
      outcome = "deactivated";
    } else {
      await trx.deleteFrom("printers").where("id", "=", printerId).execute();
      outcome = "deleted";
    }
    await audit(
      trx,
      actor,
      "printers",
      printerId,
      { name: printer.name, is_active: printer.is_active },
      outcome === "deleted" ? null : { is_active: false },
    );
    await bumpStoreVersion(trx, actor, storeId);
    return outcome;
  });
}

/** Replaces a kitchen printer's routes. No routes make it a default kitchen printer (Counter's rule). */
export async function setPrinterRoutes(
  db: Kysely<DB>,
  actor: Actor,
  storeId: string,
  printerId: string,
  categoryIds: string[],
  dishIds: string[],
): Promise<void> {
  const categories = [...new Set(categoryIds)];
  const dishes = [...new Set(dishIds)];
  if (categories.length > 200 || dishes.length > 500) throw new DeviceConfigError("Terlalu banyak rute untuk satu printer.");
  if ([...categories, ...dishes].some((id) => !isUuid(id))) throw new DeviceConfigError("Kategori atau menu tidak ditemukan.");
  await db.transaction().execute(async (trx) => {
    await checkStore(trx, actor, storeId);
    const printer = await trx
      .selectFrom("printers")
      .select(["id", "role"])
      .where("id", "=", printerId)
      .where("store_id", "=", storeId)
      .forUpdate()
      .executeTakeFirst();
    if (!printer) throw new DeviceConfigError("Printer tidak ditemukan.");
    if (printer.role !== "kitchen") throw new DeviceConfigError("Rute hanya untuk printer dapur.");
    if (categories.length) {
      const found = await trx
        .selectFrom("categories")
        .select("id")
        .where("id", "in", categories)
        .where("merchant_id", "=", actor.merchantId)
        .execute();
      if (found.length !== categories.length) throw new DeviceConfigError("Kategori tidak ditemukan.");
    }
    if (dishes.length) {
      const found = await trx
        .selectFrom("dishes")
        .select("id")
        .where("id", "in", dishes)
        .where("merchant_id", "=", actor.merchantId)
        .where("deleted_at", "is", null)
        .execute();
      if (found.length !== dishes.length) throw new DeviceConfigError("Menu tidak ditemukan.");
    }
    const before = await trx.selectFrom("print_routes").select(["category_id", "dish_id"]).where("printer_id", "=", printerId).execute();
    await trx.deleteFrom("print_routes").where("printer_id", "=", printerId).execute();
    const rows = [
      ...categories.map((id) => ({
        printer_id: printerId,
        category_id: id,
        dish_id: null,
      })),
      ...dishes.map((id) => ({
        printer_id: printerId,
        category_id: null,
        dish_id: id,
      })),
    ];
    if (rows.length) await trx.insertInto("print_routes").values(rows).execute();
    await audit(trx, actor, "print_routes", printerId, before, {
      categoryIds: categories,
      dishIds: dishes,
    });
    await bumpStoreVersion(trx, actor, storeId);
  });
}
