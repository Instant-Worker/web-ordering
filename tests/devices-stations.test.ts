import { randomUUID } from "node:crypto";
import path from "node:path";
import { Kysely, PostgresDialect } from "kysely";
import { Client, Pool } from "pg";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { migrate } from "@/server/db/migrations";
import { routeToStations } from "@/server/printing/stations";
import type { DB } from "@/server/db/types";

vi.mock("server-only", () => ({}));

const devices = await import("@/server/stores/devices");
const config = await import("@/server/stores/config");
const service = await import("@/server/menu/service");
const counterAuth = await import("@/server/counter/auth");
const stations = await import("@/server/stores/print-stations");
const { registerCounterDevice, holdStations } = await import("./counter-device");

const { DeviceConfigError } = devices;

let orderNo = 0;
const orderRow = (merchantId: string, storeId: string, prefix: string) => ({
  merchant_id: merchantId,
  store_id: storeId,
  channel: "dine_in",
  order_no: `${prefix}-${++orderNo}`,
  business_date: "2026-11-08",
  rounding_mode: "none",
  status: "placed",
  payment_status: "unpaid",
  subtotal: 1000,
  discount_total: 0,
  charge_total: 0,
  grand_total: 1000,
});

const testDatabaseUrl = process.env.TEST_DATABASE_URL;

describe.skipIf(!testDatabaseUrl)("Counter devices and print stations from Studio against PostgreSQL", () => {
  let db: Kysely<DB>;
  let owner: { merchantId: string; membershipId: string | null };
  let limited: { merchantId: string; membershipId: string | null };
  let other: { merchantId: string; membershipId: string | null };
  let tebet: string;
  let kemang: string;
  const cat: Record<string, string> = {};
  const dish: Record<string, string> = {};

  const version = async (storeId: string) =>
    (await db.selectFrom("store_settings").select("version").where("store_id", "=", storeId).executeTakeFirst())?.version ?? 0;
  const auditCount = async (table: string) =>
    Number((await db.selectFrom("settings_audit_log").select((eb) => eb.fn.countAll<string>().as("n")).where("table_name", "=", table).executeTakeFirstOrThrow()).n);

  beforeAll(async () => {
    const client = new Client({ connectionString: testDatabaseUrl });
    await client.connect();
    await client.query("DROP SCHEMA public CASCADE; CREATE SCHEMA public;");
    await migrate(client, path.join(process.cwd(), "db/migrations"));
    await client.end();
    db = new Kysely<DB>({ dialect: new PostgresDialect({ pool: new Pool({ connectionString: testDatabaseUrl }) }) });
    const [a, b] = await db
      .insertInto("merchants")
      .values([
        { name: "Nostro Cafe", slug: "nostro-cafe", status: "active" },
        { name: "Kopi Lain", slug: "kopi-lain", status: "active" },
      ])
      .returning("id")
      .execute();
    await db.insertInto("merchant_settings").values([{ merchant_id: a.id }, { merchant_id: b.id }]).execute();
    owner = { merchantId: a.id, membershipId: null };
    other = { merchantId: b.id, membershipId: null };
    const store = (code: string, name: string) => config.parseStoreInput({ code, name, address: "", phone: "", timezone: "", isActive: true });
    tebet = await config.createStore(db, owner, store("TBT", "Nostro Cafe Tebet"));
    kemang = await config.createStore(db, owner, store("KMG", "Nostro Cafe Kemang"));
    await config.createStore(db, other, store("LN1", "Kopi Lain Senopati"));

    for (const name of ["Pasta", "Rice", "Cold · Coffee"]) cat[name] = await service.createCategory(db, owner, name);
    const add = async (name: string, price: number, category: string) =>
      (dish[name] = await service.createDish(
        db,
        owner,
        { name, description: null, kind: "item", basePrice: price, sku: null, plu: null, isActive: true },
        [cat[category]],
      ));
    await add("Spaghetti Aglio Olio", 68000, "Pasta");
    await add("Chicken with Balckpaper Sauce", 72000, "Rice");
    await add("Iced Caffe Latte", 38000, "Cold · Coffee");
    cat.Lain = await service.createCategory(db, other, "Lain");

    const user = await db.insertInto("users").values({ email: "manajer@nostro.test", full_name: "Manajer Kemang" }).returning("id").executeTakeFirstOrThrow();
    const role = await db.insertInto("roles").values({ merchant_id: a.id, name: "Manajer toko" }).returning("id").executeTakeFirstOrThrow();
    const membership = await db
      .insertInto("memberships")
      .values({ user_id: user.id, merchant_id: a.id, role_id: role.id, status: "active" })
      .returning("id")
      .executeTakeFirstOrThrow();
    await db.insertInto("membership_stores").values({ merchant_id: a.id, membership_id: membership.id, store_id: kemang }).execute();
    limited = { merchantId: a.id, membershipId: membership.id };
  });

  afterAll(async () => {
    await db?.destroy();
  });

  let kasir: string;
  let kasirToken: string;
  let kasirStation: string;

  const stationIdByName = async (storeId: string, name: string) =>
    (await stations.listPrintStations(db, owner.merchantId, null, storeId)).find((s) => s.name === name)!.id;

  it("gives every store its Kasir station, made with the store", async () => {
    for (const store of [tebet, kemang]) {
      const [kasirStationRow, ...rest] = await stations.listPrintStations(db, owner.merchantId, null, store);
      expect(rest).toEqual([]);
      expect(kasirStationRow).toMatchObject({ name: "Kasir", isCashier: true, categoryIds: [], dishIds: [], deviceIds: [] });
    }
    kasirStation = await stationIdByName(tebet, "Kasir");
    // The other merchant's store has its own, and nobody else sees it.
    expect(await stations.listPrintStations(db, other.merchantId, null, tebet)).toEqual([]);
    expect(await stations.listPrintStations(db, limited.merchantId, limited.membershipId, tebet)).toEqual([]);
    // One active Kasir station per store, in the database as well.
    await expect(
      db.insertInto("print_stations").values({ merchant_id: owner.merchantId, store_id: tebet, name: "Kasir dua", is_cashier: true }).execute(),
    ).rejects.toThrow(/print_stations_cashier_uq/);
  });

  it("lists a store's devices with the stations each prints for, and keeps staff of one store and other merchants out", async () => {
    const paired = await registerCounterDevice(db, { merchantId: owner.merchantId, storeId: tebet, code: "KASIR-1", name: "Kasir depan" });
    kasir = paired.deviceId;
    kasirToken = paired.deviceToken;
    await holdStations(db, { merchantId: owner.merchantId, storeId: tebet, deviceId: kasir, stationIds: [kasirStation] });
    const kemangDevice = await registerCounterDevice(db, { merchantId: owner.merchantId, storeId: kemang, code: "KASIR-1", name: "Kasir Kemang" });
    // The same code in another store is fine.
    expect(kemangDevice.deviceId).not.toBe(kasir);

    const [listed] = await devices.listStoreDevices(db, owner.merchantId, null, tebet);
    expect(listed).toMatchObject({ id: kasir, code: "KASIR-1", name: "Kasir depan", status: "active", allowedChannels: null, stationIds: [kasirStation] });
    expect((await stations.listPrintStations(db, owner.merchantId, null, tebet))[0].deviceIds).toEqual([kasir]);

    await expect(devices.setDeviceEnabled(db, limited, kasir, false)).rejects.toThrow(/Toko tidak ditemukan/);
    await expect(devices.setDeviceEnabled(db, other, kasir, false)).rejects.toThrow(/Perangkat tidak ditemukan/);
    expect(await devices.listStoreDevices(db, limited.merchantId, limited.membershipId, tebet)).toEqual([]);
    expect(await devices.listStoreDevices(db, other.merchantId, null, tebet)).toEqual([]);
    expect(await devices.listOpenPrintJobs(db, limited.merchantId, limited.membershipId, tebet)).toEqual([]);
    expect(await devices.listStoreDevices(db, limited.merchantId, limited.membershipId, kemang)).toHaveLength(1);
  });

  it("refuses to hold a station of another store, in the database too", async () => {
    const kemangStation = await stationIdByName(kemang, "Kasir");
    await expect(
      db.insertInto("device_print_stations").values({ merchant_id: owner.merchantId, store_id: tebet, device_id: kasir, station_id: kemangStation }).execute(),
    ).rejects.toThrow(/device_print_stations_station_id_store_id_fkey/);
    // A device of Kemang cannot be written down as a Tebet device either.
    const kemangDevice = (await devices.listStoreDevices(db, owner.merchantId, null, kemang))[0];
    await expect(
      db.insertInto("device_print_stations").values({ merchant_id: owner.merchantId, store_id: tebet, device_id: kemangDevice.id, station_id: kasirStation }).execute(),
    ).rejects.toThrow(/device_print_stations_device_id_store_id_fkey/);
  });

  it("limits a device's channels and stores 'every channel' as null so new channels follow the store", async () => {
    const v = await version(tebet);
    await devices.setDeviceChannels(db, owner, kasir, ["takeaway", "takeaway"]);
    expect((await devices.listStoreDevices(db, owner.merchantId, null, tebet))[0].allowedChannels).toEqual(["takeaway"]);
    expect(await version(tebet)).toBe(v + 1);
    await devices.setDeviceChannels(db, owner, kasir, ["takeaway", "dine_in"]);
    expect((await devices.listStoreDevices(db, owner.merchantId, null, tebet))[0].allowedChannels).toBeNull();
    await expect(devices.setDeviceChannels(db, owner, kasir, [])).rejects.toThrow(/minimal satu/);
    await expect(devices.setDeviceChannels(db, owner, kasir, ["delivery"])).rejects.toThrow(/tidak dikenal/);
  });

  it("disabling signs the device out and refuses its token; enabling lets it back in", async () => {
    const device = await counterAuth.authenticateDevice(db, kasirToken);
    expect(device.id).toBe(kasir);
    const session = await db
      .insertInto("counter_sessions")
      .values({ device_id: kasir, membership_id: limited.membershipId!, token_hash: "hash-kasir", expires_at: new Date(Date.now() + 3_600_000) })
      .returning("id")
      .executeTakeFirstOrThrow();

    await devices.setDeviceEnabled(db, owner, kasir, false);
    await expect(counterAuth.authenticateDevice(db, kasirToken)).rejects.toThrow();
    const row = await db.selectFrom("counter_sessions").select("revoked_at").where("id", "=", session.id).executeTakeFirstOrThrow();
    expect(row.revoked_at).not.toBeNull();
    expect((await devices.listStoreDevices(db, owner.merchantId, null, tebet)).find((d) => d.id === kasir)?.status).toBe("disabled");
    // A disabled device prints for no station: its jobs would go nowhere.
    expect((await stations.listPrintStations(db, owner.merchantId, null, tebet))[0].deviceIds).toEqual([]);

    await devices.setDeviceEnabled(db, owner, kasir, true);
    expect((await counterAuth.authenticateDevice(db, kasirToken)).id).toBe(kasir);
    expect((await stations.listPrintStations(db, owner.merchantId, null, tebet))[0].deviceIds).toEqual([kasir]);
  });

  let dapur: string;
  let bar: string;

  it("adds and renames a station, with a name that is free in the store, and bumps the store version", async () => {
    const v = await version(tebet);
    dapur = await stations.savePrintStation(db, owner, { id: null, storeId: tebet, name: "  Dapur   Panas " });
    bar = await stations.savePrintStation(db, owner, { id: null, storeId: tebet, name: "Bar" });
    expect(await version(tebet)).toBe(v + 2);
    expect((await stations.listPrintStations(db, owner.merchantId, null, tebet)).map((s) => [s.name, s.isCashier])).toEqual([
      ["Kasir", true],
      ["Dapur Panas", false],
      ["Bar", false],
    ]);
    await expect(stations.savePrintStation(db, owner, { id: null, storeId: tebet, name: " dapur panas " })).rejects.toThrow(/sudah dipakai di toko ini/);
    await expect(stations.savePrintStation(db, owner, { id: bar, storeId: tebet, name: "KASIR" })).rejects.toThrow(/sudah dipakai di toko ini/);
    await expect(stations.savePrintStation(db, owner, { id: null, storeId: tebet, name: "" })).rejects.toThrow(/nama station/);
    await expect(stations.savePrintStation(db, owner, { id: null, storeId: tebet, name: "x".repeat(41) })).rejects.toThrow(/nama station/);
    // Renaming a station to its own name is fine, and so is the same name in another store.
    await stations.savePrintStation(db, owner, { id: bar, storeId: tebet, name: "Bar" });
    await stations.savePrintStation(db, owner, { id: null, storeId: kemang, name: "Bar" });
    expect(await auditCount("print_stations")).toBe(4);
  });

  it("keeps stations to the store and merchant they belong to", async () => {
    await expect(stations.savePrintStation(db, limited, { id: null, storeId: tebet, name: "Bar 2" })).rejects.toThrow(/Toko tidak ditemukan/);
    await expect(stations.savePrintStation(db, other, { id: null, storeId: tebet, name: "Bar 2" })).rejects.toThrow(/Toko tidak ditemukan/);
    // A station id of Tebet used in Kemang is not found there.
    await expect(stations.savePrintStation(db, owner, { id: bar, storeId: kemang, name: "Bar 3" })).rejects.toThrow(/Station tidak ditemukan/);
    await expect(stations.setStationRoutes(db, owner, kemang, bar, [cat.Pasta], [])).rejects.toThrow(/Station tidak ditemukan/);
    await expect(stations.setStationRoutes(db, other, tebet, bar, [], [])).rejects.toThrow(/Toko tidak ditemukan/);
    await expect(stations.removePrintStation(db, other, tebet, bar)).rejects.toThrow(/Toko tidak ditemukan/);
    await expect(stations.removePrintStation(db, owner, kemang, bar)).rejects.toThrow(/Station tidak ditemukan/);
    expect(await stations.previewRouting(db, other.merchantId, null, tebet, dish["Iced Caffe Latte"])).toBeNull();
    expect(await stations.dishesWithoutStation(db, other.merchantId, null, tebet)).toEqual([]);
  });

  it("assigns categories, with a dish override, only within the merchant; the refusals change nothing", async () => {
    const v = await version(tebet);
    await stations.setStationRoutes(db, owner, tebet, dapur, [cat.Pasta, cat.Pasta, cat.Rice], []);
    await stations.setStationRoutes(db, owner, tebet, bar, [cat["Cold · Coffee"]], [dish["Spaghetti Aglio Olio"]]);
    expect(await version(tebet)).toBe(v + 2);
    const listed = await stations.listPrintStations(db, owner.merchantId, null, tebet);
    expect(listed.find((s) => s.id === dapur)!.categoryIds.slice().sort()).toEqual([cat.Pasta, cat.Rice].sort());
    expect(listed.find((s) => s.id === bar)).toMatchObject({ categoryIds: [cat["Cold · Coffee"]], dishIds: [dish["Spaghetti Aglio Olio"]] });

    await expect(stations.setStationRoutes(db, owner, tebet, dapur, [cat.Lain], [])).rejects.toThrow(/Kategori tidak ditemukan/);
    await expect(stations.setStationRoutes(db, owner, tebet, dapur, [], [randomUUID()])).rejects.toThrow(/Menu tidak ditemukan/);
    await expect(stations.setStationRoutes(db, owner, tebet, dapur, ["bukan-uuid"], [])).rejects.toThrow(DeviceConfigError);
    await expect(stations.setStationRoutes(db, owner, tebet, "bukan-uuid", [], [])).rejects.toThrow(DeviceConfigError);
    expect((await stations.listPrintStations(db, owner.merchantId, null, tebet)).find((s) => s.id === dapur)!.categoryIds.slice().sort()).toEqual([cat.Pasta, cat.Rice].sort());
    // The assignments are of the station: Kemang's stations know none of this.
    expect((await stations.listPrintStations(db, owner.merchantId, null, kemang)).every((s) => !s.categoryIds.length && !s.dishIds.length)).toBe(true);
  });

  it("sends a dish to its own stations first, then to those of its categories, else to none", async () => {
    // Spaghetti is in Pasta (Dapur) but has its own assignment (Bar): the dish wins.
    const spaghetti = await stations.previewRouting(db, owner.merchantId, null, tebet, dish["Spaghetti Aglio Olio"]);
    expect(spaghetti).toMatchObject({ unassigned: false, stationsWithoutDevice: ["Bar"] });
    expect(spaghetti!.stations.map((s) => s.name)).toEqual(["Bar"]);
    const rice = await stations.previewRouting(db, owner.merchantId, null, tebet, dish["Chicken with Balckpaper Sauce"]);
    expect(rice!.stations.map((s) => s.name)).toEqual(["Dapur Panas"]);
    // A dish in two categories goes to both stations, and a dish may be on several stations.
    await db.insertInto("category_dishes").values({ category_id: cat["Cold · Coffee"], dish_id: dish["Chicken with Balckpaper Sauce"] }).execute();
    expect((await stations.previewRouting(db, owner.merchantId, null, tebet, dish["Chicken with Balckpaper Sauce"]))!.stations.map((s) => s.name).sort()).toEqual(["Bar", "Dapur Panas"]);
    await db.deleteFrom("category_dishes").where("category_id", "=", cat["Cold · Coffee"]).where("dish_id", "=", dish["Chicken with Balckpaper Sauce"]).execute();
    // A store that assigned nothing yet has no item "without a station": one ordinary ticket at the Kasir, no flag in Studio.
    const none = await stations.previewRouting(db, owner.merchantId, null, kemang, dish["Spaghetti Aglio Olio"]);
    expect(none).toMatchObject({ unassigned: false, stationsWithoutDevice: [] });
    expect(none!.stations.map((s) => s.name)).toEqual(["Kasir"]);
    expect(await stations.dishesWithoutStation(db, owner.merchantId, null, kemang)).toEqual([]);
    // Once it assigns one category, the rest are without a station: the slip and the flag start.
    const kemangBar = await stationIdByName(kemang, "Bar");
    await stations.setStationRoutes(db, owner, kemang, kemangBar, [cat.Pasta], []);
    expect(await stations.previewRouting(db, owner.merchantId, null, kemang, dish["Spaghetti Aglio Olio"])).toMatchObject({ unassigned: false });
    expect(await stations.previewRouting(db, owner.merchantId, null, kemang, dish["Iced Caffe Latte"])).toMatchObject({ unassigned: true, stationsWithoutDevice: [] });
    expect((await stations.dishesWithoutStation(db, owner.merchantId, null, kemang)).map((d) => d.name).sort()).toEqual(["Chicken with Balckpaper Sauce", "Iced Caffe Latte"]);
    await stations.setStationRoutes(db, owner, kemang, kemangBar, [], []);
    expect(await stations.dishesWithoutStation(db, owner.merchantId, null, kemang)).toEqual([]);
    expect(await stations.dishesWithoutStation(db, owner.merchantId, null, tebet)).toEqual([]);
    // A dish of another merchant is not previewed.
    expect(await stations.previewRouting(db, owner.merchantId, null, tebet, randomUUID())).toBeNull();
  });

  it("reads the stations of a dish into the order's items when it is made, and a later change does not touch them", async () => {
    const order = await db
      .insertInto("orders")
      .values(orderRow(owner.merchantId, tebet, "UJI-1"))
      .returning("id")
      .executeTakeFirstOrThrow();
    const item = (dishId: string) => ({ order_id: order.id, dish_id: dishId, name_snapshot: "x", unit_price: 1000, qty: 1, line_total: 1000 });
    const [spaghetti, rice] = await db
      .insertInto("order_items")
      .values([item(dish["Spaghetti Aglio Olio"]), item(dish["Chicken with Balckpaper Sauce"])])
      .returning(["id", "print_station_ids"])
      .execute();
    expect(spaghetti.print_station_ids).toEqual([bar]);
    expect(rice.print_station_ids).toEqual([dapur]);
    await stations.setStationRoutes(db, owner, tebet, dapur, [], [dish["Spaghetti Aglio Olio"]]);
    const after = await db.selectFrom("order_items").select(["id", "print_station_ids"]).where("order_id", "=", order.id).execute();
    expect(after.find((r) => r.id === spaghetti.id)!.print_station_ids).toEqual([bar]);
    expect(after.find((r) => r.id === rice.id)!.print_station_ids).toEqual([dapur]);
    // New orders read the new assignment: Spaghetti now goes to the Dapur and the Bar.
    const later = await db.insertInto("orders").values(orderRow(owner.merchantId, tebet, "UJI-2")).returning("id").executeTakeFirstOrThrow();
    const fresh = await db.insertInto("order_items").values({ ...item(dish["Spaghetti Aglio Olio"]), order_id: later.id }).returning("print_station_ids").executeTakeFirstOrThrow();
    expect([...fresh.print_station_ids!].sort()).toEqual([dapur, bar].sort());
    await stations.setStationRoutes(db, owner, tebet, dapur, [cat.Pasta, cat.Rice], []);
  });

  it("splits items by station, skipping a station that was taken off, and leaves the rest unassigned", () => {
    const items = [
      { id: "a", stationIds: ["s1"] },
      { id: "b", stationIds: ["s1", "s2"] },
      { id: "c", stationIds: [] },
      { id: "d", stationIds: ["gone"] },
      { id: "e", stationIds: ["s2", "s2"] },
    ];
    const { byStation, unassigned } = routeToStations(items, new Set(["s1", "s2"]));
    expect([...byStation.entries()]).toEqual([
      ["s1", ["a", "b"]],
      ["s2", ["b", "e"]],
    ]);
    expect(unassigned).toEqual(["c", "d"]);
  });

  it("lists failed and uncertain print jobs with the station and the Indonesian explanation", async () => {
    await db
      .insertInto("print_jobs")
      .values([
        { store_id: tebet, station_id: kasirStation, type: "receipt", status: "failed", error_code: "printer_offline", attempts: 3 },
        { store_id: tebet, station_id: kasirStation, type: "kitchen_ticket", status: "uncertain", attempts: 1 },
        { store_id: tebet, station_id: kasirStation, type: "bill", status: "printed", attempts: 1 },
      ])
      .execute();
    const jobs = await devices.listOpenPrintJobs(db, owner.merchantId, null, tebet);
    expect(jobs.map((j) => j.status).sort()).toEqual(["failed", "uncertain"]);
    const failed = jobs.find((j) => j.status === "failed")!;
    expect(failed).toMatchObject({ stationName: "Kasir", kind: "receipt", attempts: 3 });
    expect(failed.error?.code).toBe("printer_offline");
    expect(failed.error?.title).toBeTruthy();
    expect(jobs.find((j) => j.status === "uncertain")!.error).toBeNull();
    // An open job needs a station (a printed one from before stations does not).
    await expect(db.insertInto("print_jobs").values({ store_id: tebet, type: "receipt", status: "queued" }).execute()).rejects.toThrow(/print_jobs_check/);
  });

  it("deletes a station that never printed and only switches off one with history; the Kasir station stays", async () => {
    await holdStations(db, { merchantId: owner.merchantId, storeId: tebet, deviceId: kasir, stationIds: [kasirStation, dapur, bar] });
    expect(await stations.removePrintStation(db, owner, tebet, dapur)).toBe("deleted");
    // Gone with its assignments and the devices that held it; its items fall to "TANPA STATION".
    expect(await db.selectFrom("print_station_routes").select("station_id").where("station_id", "=", dapur).execute()).toEqual([]);
    expect(await db.selectFrom("device_print_stations").select("station_id").where("station_id", "=", dapur).execute()).toEqual([]);

    await db.insertInto("print_jobs").values({ store_id: tebet, station_id: bar, type: "receipt", status: "printed" }).execute();
    expect(await stations.removePrintStation(db, owner, tebet, bar)).toBe("deactivated");
    const left = await stations.listPrintStations(db, owner.merchantId, null, tebet);
    expect(left.map((s) => s.name)).toEqual(["Kasir"]);
    // Its name is free again.
    await stations.savePrintStation(db, owner, { id: null, storeId: tebet, name: "Bar" });
    await expect(stations.removePrintStation(db, owner, tebet, kasirStation)).rejects.toThrow(/Station Kasir tidak bisa dihapus/);
    await expect(stations.removePrintStation(db, owner, tebet, dapur)).rejects.toThrow(/Station tidak ditemukan/);
  });
});
