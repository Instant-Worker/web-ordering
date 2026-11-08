import { sql, type Kysely, type Transaction } from "kysely";
import type { DB } from "@/server/db/types";
import { audit, type Actor } from "@/server/menu/service";
import { isUuid } from "@/server/menu/validation";
import { activeStations, stationHolders, storeHasAssignments } from "@/server/printing/stations";
import { DeviceConfigError, bumpStoreVersion, checkStore, storeVisible } from "./devices";

/**
 * Print stations of one store, as Servana Studio manages them (ADR-110): create, rename and remove a
 * station, and assign categories and dishes to it. A device is paired to a station in the app, not
 * here. A change reaches new orders only: the stations of an order are read when it is made.
 * Every query names the merchant and the store.
 */

type Db = Kysely<DB> | Transaction<DB>;

export interface PrintStationRow {
  id: string;
  name: string;
  isCashier: boolean;
  categoryIds: string[];
  dishIds: string[];
  /** Active devices that print for this station. None: its tickets wait (and the Kasir station's slips too). */
  deviceIds: string[];
}

const NAME_TAKEN = 'Nama station ini sudah dipakai di toko ini. Pakai nama lain, misalnya "Dapur 2".';

export function parseStationName(value: string | undefined): string {
  const name = (value ?? "").trim().replace(/\s+/g, " ");
  if (!name || name.length > 40) throw new DeviceConfigError("Isi nama station, paling panjang 40 karakter.");
  return name;
}

export async function listPrintStations(db: Db, merchantId: string, membershipId: string | null, storeId: string): Promise<PrintStationRow[]> {
  if (!(await storeVisible(db, merchantId, membershipId, storeId))) return [];
  const [stations, routes, holders] = await Promise.all([
    activeStations(db, merchantId, storeId),
    db
      .selectFrom("print_station_routes")
      .select(["station_id", "category_id", "dish_id"])
      .where("merchant_id", "=", merchantId)
      .where("store_id", "=", storeId)
      .execute(),
    stationHolders(db, merchantId, storeId),
  ]);
  return stations.map((s) => ({
    id: s.id,
    name: s.name,
    isCashier: s.isCashier,
    categoryIds: routes.filter((r) => r.station_id === s.id && r.category_id).map((r) => r.category_id!),
    dishIds: routes.filter((r) => r.station_id === s.id && r.dish_id).map((r) => r.dish_id!),
    deviceIds: holders.get(s.id) ?? [],
  }));
}

/** Adds a station, or renames one. The Kasir station is made with the store and cannot be added again. */
export async function savePrintStation(db: Kysely<DB>, actor: Actor, input: { id: string | null; storeId: string; name: string }): Promise<string> {
  const name = parseStationName(input.name);
  return db.transaction().execute(async (trx) => {
    await checkStore(trx, actor, input.storeId);
    const taken = await trx
      .selectFrom("print_stations")
      .select("id")
      .where("merchant_id", "=", actor.merchantId)
      .where("store_id", "=", input.storeId)
      .where("is_active", "=", true)
      .where(sql<string>`lower(btrim(name))`, "=", name.toLowerCase())
      .$if(Boolean(input.id && isUuid(input.id)), (qb) => qb.where("id", "<>", input.id!))
      .executeTakeFirst();
    if (taken) throw new DeviceConfigError(NAME_TAKEN);
    if (input.id) {
      if (!isUuid(input.id)) throw new DeviceConfigError("Station tidak ditemukan.");
      const existing = await trx
        .selectFrom("print_stations")
        .select(["id", "name"])
        .where("id", "=", input.id)
        .where("merchant_id", "=", actor.merchantId)
        .where("store_id", "=", input.storeId)
        .where("is_active", "=", true)
        .forUpdate()
        .executeTakeFirst();
      if (!existing) throw new DeviceConfigError("Station tidak ditemukan.");
      await trx.updateTable("print_stations").set({ name }).where("id", "=", input.id).execute();
      await audit(trx, actor, "print_stations", input.id, { name: existing.name }, { name });
      await bumpStoreVersion(trx, actor, input.storeId);
      return input.id;
    }
    const next = await trx
      .selectFrom("print_stations")
      .select(sql<number>`coalesce(max(sort_order), 0) + 1`.as("n"))
      .where("merchant_id", "=", actor.merchantId)
      .where("store_id", "=", input.storeId)
      .executeTakeFirstOrThrow();
    const row = await trx
      .insertInto("print_stations")
      .values({ merchant_id: actor.merchantId, store_id: input.storeId, name, sort_order: next.n })
      .returning("id")
      .executeTakeFirstOrThrow();
    await audit(trx, actor, "print_stations", row.id, undefined, { name, storeId: input.storeId });
    await bumpStoreVersion(trx, actor, input.storeId);
    return row.id;
  });
}

/**
 * Removes a station that never printed; one with print history is switched off, because its jobs stay in
 * the records. Its assignments and the devices paired to it go either way; its items fall to "TANPA
 * STATION". The Kasir station stays.
 */
export async function removePrintStation(db: Kysely<DB>, actor: Actor, storeId: string, stationId: string): Promise<"deleted" | "deactivated"> {
  return db.transaction().execute(async (trx) => {
    await checkStore(trx, actor, storeId);
    if (!isUuid(stationId)) throw new DeviceConfigError("Station tidak ditemukan.");
    const station = await trx
      .selectFrom("print_stations")
      .select(["id", "name", "is_cashier"])
      .where("id", "=", stationId)
      .where("merchant_id", "=", actor.merchantId)
      .where("store_id", "=", storeId)
      .where("is_active", "=", true)
      .forUpdate()
      .executeTakeFirst();
    if (!station) throw new DeviceConfigError("Station tidak ditemukan.");
    if (station.is_cashier) throw new DeviceConfigError("Station Kasir tidak bisa dihapus. Struk dan tiket tanpa station tercetak di sana.");
    await trx.deleteFrom("print_station_routes").where("station_id", "=", stationId).where("store_id", "=", storeId).execute();
    await trx.deleteFrom("device_print_stations").where("station_id", "=", stationId).where("store_id", "=", storeId).execute();
    const used = await trx.selectFrom("print_jobs").select("id").where("station_id", "=", stationId).limit(1).executeTakeFirst();
    let outcome: "deleted" | "deactivated";
    if (used) {
      await trx.updateTable("print_stations").set({ is_active: false }).where("id", "=", stationId).execute();
      outcome = "deactivated";
    } else {
      await trx.deleteFrom("print_stations").where("id", "=", stationId).execute();
      outcome = "deleted";
    }
    await audit(trx, actor, "print_stations", stationId, { name: station.name, is_active: true }, outcome === "deleted" ? null : { is_active: false });
    await bumpStoreVersion(trx, actor, storeId);
    return outcome;
  });
}

/**
 * Replaces the categories and dishes a station prints. A dish listed here goes to this station and the
 * others that list it, whatever its category says; a dish not listed anywhere follows its categories.
 */
export async function setStationRoutes(
  db: Kysely<DB>,
  actor: Actor,
  storeId: string,
  stationId: string,
  categoryIds: string[],
  dishIds: string[],
): Promise<void> {
  const categories = [...new Set(categoryIds)];
  const dishes = [...new Set(dishIds)];
  if (categories.length > 200 || dishes.length > 500) throw new DeviceConfigError("Terlalu banyak penugasan untuk satu station.");
  if ([stationId, ...categories, ...dishes].some((id) => !isUuid(id))) throw new DeviceConfigError("Station, kategori atau menu tidak ditemukan.");
  await db.transaction().execute(async (trx) => {
    await checkStore(trx, actor, storeId);
    const station = await trx
      .selectFrom("print_stations")
      .select("id")
      .where("id", "=", stationId)
      .where("merchant_id", "=", actor.merchantId)
      .where("store_id", "=", storeId)
      .where("is_active", "=", true)
      .forUpdate()
      .executeTakeFirst();
    if (!station) throw new DeviceConfigError("Station tidak ditemukan.");
    if (categories.length) {
      const found = await trx.selectFrom("categories").select("id").where("id", "in", categories).where("merchant_id", "=", actor.merchantId).execute();
      if (found.length !== categories.length) throw new DeviceConfigError("Kategori tidak ditemukan.");
    }
    if (dishes.length) {
      const found = await trx
        .selectFrom("dishes")
        .select("id")
        .where("id", "in", dishes)
        .where("merchant_id", "=", actor.merchantId)
        .where("kind", "=", "item")
        .where("deleted_at", "is", null)
        .execute();
      if (found.length !== dishes.length) throw new DeviceConfigError("Menu tidak ditemukan.");
    }
    const before = await trx
      .selectFrom("print_station_routes")
      .select(["category_id", "dish_id"])
      .where("station_id", "=", stationId)
      .where("merchant_id", "=", actor.merchantId)
      .where("store_id", "=", storeId)
      .execute();
    await trx.deleteFrom("print_station_routes").where("station_id", "=", stationId).where("merchant_id", "=", actor.merchantId).where("store_id", "=", storeId).execute();
    const rows = [
      ...categories.map((id) => ({ merchant_id: actor.merchantId, store_id: storeId, station_id: stationId, category_id: id, dish_id: null })),
      ...dishes.map((id) => ({ merchant_id: actor.merchantId, store_id: storeId, station_id: stationId, category_id: null, dish_id: id })),
    ];
    if (rows.length) await trx.insertInto("print_station_routes").values(rows).execute();
    await audit(
      trx,
      actor,
      "print_station_routes",
      stationId,
      { categoryIds: before.filter((r) => r.category_id).map((r) => r.category_id), dishIds: before.filter((r) => r.dish_id).map((r) => r.dish_id) },
      { categoryIds: categories, dishIds: dishes },
    );
    await bumpStoreVersion(trx, actor, storeId);
  });
}

export interface RoutingPreview {
  dishId: string;
  stations: { id: string; name: string; deviceIds: string[] }[];
  /** No station, in a store that assigns: the item prints on the "TANPA STATION" slip at the Kasir station. */
  unassigned: boolean;
  /** Stations (or the Kasir station, for an unassigned item) that no device prints for yet. */
  stationsWithoutDevice: string[];
}

/** Where an item prints now, and the warnings for it: no station, or a station no device prints for. */
export async function previewRouting(db: Db, merchantId: string, membershipId: string | null, storeId: string, dishId: string): Promise<RoutingPreview | null> {
  if (!isUuid(dishId) || !(await storeVisible(db, merchantId, membershipId, storeId))) return null;
  const dish = await db
    .selectFrom("dishes")
    .select(["id", sql<string[]>`print_stations_for_dish(${storeId}::uuid, id)`.as("station_ids")])
    .where("id", "=", dishId)
    .where("merchant_id", "=", merchantId)
    .where("kind", "=", "item")
    .where("deleted_at", "is", null)
    .executeTakeFirst();
  if (!dish) return null;
  const [stations, holders] = await Promise.all([activeStations(db, merchantId, storeId), stationHolders(db, merchantId, storeId)]);
  // Nothing assigned in the store yet: no item is "without a station"; the order is one ticket at the Kasir station.
  const noStation = dish.station_ids.length === 0;
  const unassigned = noStation && (await storeHasAssignments(db, merchantId, storeId));
  const targets = noStation ? stations.filter((s) => s.isCashier) : stations.filter((s) => dish.station_ids.includes(s.id));
  return {
    dishId,
    stations: targets.map((s) => ({ id: s.id, name: s.name, deviceIds: holders.get(s.id) ?? [] })),
    unassigned,
    stationsWithoutDevice: targets.filter((s) => !(holders.get(s.id)?.length)).map((s) => s.name),
  };
}

/** Dishes that go to no station, for Studio to flag; none while the store has assigned nothing at all. Items of the menu only, not customization options. */
export async function dishesWithoutStation(db: Db, merchantId: string, membershipId: string | null, storeId: string): Promise<{ id: string; name: string }[]> {
  if (!(await storeVisible(db, merchantId, membershipId, storeId)) || !(await storeHasAssignments(db, merchantId, storeId))) return [];
  return db
    .selectFrom("dishes")
    .select(["id", "name"])
    .where("merchant_id", "=", merchantId)
    .where("kind", "=", "item")
    .where("is_active", "=", true)
    .where("deleted_at", "is", null)
    .where(sql<boolean>`cardinality(print_stations_for_dish(${storeId}::uuid, id)) = 0`)
    .orderBy("name")
    .execute();
}
