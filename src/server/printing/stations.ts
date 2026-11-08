import { sql, type Kysely, type Transaction } from "kysely";
import type { DB } from "@/server/db/types";

/*
 * Print stations (ADR-110). A station is a place that prints ("Kasir", "Dapur", "Bar") in one store.
 * A category or a dish is assigned to stations; a device holds the stations it prints for. Every
 * query here names the merchant and the store.
 */

type Db = Kysely<DB> | Transaction<DB>;

export interface StationRow {
  id: string;
  name: string;
  isCashier: boolean;
  sortOrder: number;
}

/** The title on the slip for items that have no station, printed at the Kasir station. */
export const UNASSIGNED_TITLE = "TANPA STATION";

export async function activeStations(db: Db, merchantId: string, storeId: string): Promise<StationRow[]> {
  const rows = await db
    .selectFrom("print_stations")
    .select(["id", "name", "is_cashier", "sort_order"])
    .where("merchant_id", "=", merchantId)
    .where("store_id", "=", storeId)
    .where("is_active", "=", true)
    .orderBy("sort_order")
    .orderBy("name")
    .execute();
  return rows.map((r) => ({ id: r.id, name: r.name, isCashier: r.is_cashier, sortOrder: r.sort_order }));
}

/** The active devices that hold each station of the store, by device code so the order is stable. */
export async function stationHolders(db: Db, merchantId: string, storeId: string): Promise<Map<string, string[]>> {
  const rows = await db
    .selectFrom("device_print_stations as dps")
    .innerJoin("ordering_devices as d", "d.id", "dps.device_id")
    .select(["dps.station_id", "dps.device_id"])
    .where("dps.merchant_id", "=", merchantId)
    .where("dps.store_id", "=", storeId)
    .where("d.store_id", "=", storeId)
    .where("d.type", "=", "console")
    .where("d.status", "=", "active")
    .orderBy("d.code")
    .execute();
  const holders = new Map<string, string[]>();
  for (const row of rows) holders.set(row.station_id, [...(holders.get(row.station_id) ?? []), row.device_id]);
  return holders;
}

/**
 * Whether the store has assigned any category or dish to an active station. Until it has, nothing is
 * "without a station": every item prints on one ordinary ticket at the Kasir station (owner, 8 Nov 2026).
 */
export async function storeHasAssignments(db: Db, merchantId: string, storeId: string): Promise<boolean> {
  const row = await db
    .selectFrom("print_station_routes as r")
    .innerJoin("print_stations as s", "s.id", "r.station_id")
    .select("r.station_id")
    .where("s.merchant_id", "=", merchantId)
    .where("r.merchant_id", "=", merchantId)
    .where("r.store_id", "=", storeId)
    .where("s.is_active", "=", true)
    .limit(1)
    .executeTakeFirst();
  return Boolean(row);
}

/** The stations each dish goes to now, by the rule in `print_stations_for_dish` (migration 0165). */
export async function stationsForDishes(db: Db, merchantId: string, storeId: string, dishIds: readonly string[]): Promise<Map<string, string[]>> {
  const unique = [...new Set(dishIds)];
  const result = new Map<string, string[]>();
  if (!unique.length) return result;
  const rows = await db
    .selectFrom("dishes as d")
    .select(["d.id", sql<string[]>`print_stations_for_dish(${storeId}::uuid, d.id)`.as("station_ids")])
    .where("d.merchant_id", "=", merchantId)
    .where("d.id", "in", unique)
    .execute();
  for (const row of rows) result.set(row.id, row.station_ids);
  return result;
}

/**
 * Splits items by station. An item goes to every active station in its list (a station taken off since
 * the order was made is skipped); an item left with none is unassigned and goes on the "TANPA STATION"
 * slip. Pure, so the rule is tested without a database.
 */
export function routeToStations(
  items: readonly { id: string; stationIds: readonly string[] }[],
  activeIds: ReadonlySet<string>,
): { byStation: Map<string, string[]>; unassigned: string[] } {
  const byStation = new Map<string, string[]>();
  const unassigned: string[] = [];
  for (const item of items) {
    const targets = [...new Set(item.stationIds.filter((id) => activeIds.has(id)))];
    if (!targets.length) {
      unassigned.push(item.id);
      continue;
    }
    for (const id of targets) byStation.set(id, [...(byStation.get(id) ?? []), item.id]);
  }
  return { byStation, unassigned };
}
