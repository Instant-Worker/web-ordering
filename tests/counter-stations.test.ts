import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { Kysely, PostgresDialect } from "kysely";
import { Client, Pool } from "pg";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { migrate } from "@/server/db/migrations";
import type { DB } from "@/server/db/types";

vi.mock("server-only", () => ({}));

const { handleCounterRequest } = await import("@/server/counter/http");
const { hashPassword } = await import("@/server/auth/password");
const { savePrintStation, setStationRoutes } = await import("@/server/stores/print-stations");
const { holdStations, registerCounterDevice } = await import("./counter-device");

/*
 * Servana Kasir prints by station (KSR-02, ADR-110), through the Counter API: who may set the stations a
 * device holds, one job per station and per holding device, the "TANPA STATION" slip, the stations an
 * order's items were given when it was made, and that nothing crosses a store or a merchant.
 *
 * Runs only with a disposable database: TEST_DATABASE_URL=postgres://... npm test
 */
const testDatabaseUrl = process.env.TEST_DATABASE_URL;

const MERCHANT = "4e0d0000-0000-4000-8000-000000000001";
const STORE = "4e0d0000-0000-4000-8000-000000000101";
const OWNER_ROLE = "4e0d0000-0000-4000-8000-000000000201";
const NOON = new Date("2026-09-26T12:00:00+07:00");
const PASSWORD = "kasir-uji-2026";

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- JSON answers are read loosely; the assertions are the check
type Loose = any;
interface Reply {
  status: number;
  body: { data?: Loose; error?: { code: string; message: string; details: Loose } };
  replayed: boolean;
}
interface Till {
  id: string;
  token: string;
  owner: string;
  kasir: string;
}

describe.skipIf(!testDatabaseUrl)("Print stations through the Counter API against PostgreSQL", () => {
  let db: Kysely<DB>;
  const station: Record<string, string> = {};
  const dish: Record<string, string> = {};
  let tillA: Till;
  let tillB: Till;
  let foreign: Till;
  let otherStore = "";
  let otherStation = "";
  let foreignStation = "";

  const call = async (
    till: Till,
    who: "owner" | "kasir" | null,
    method: string,
    route: string,
    opts: { body?: unknown; key?: string; device?: string | null } = {},
  ): Promise<Reply> => {
    const headers: Record<string, string> = { "content-type": "application/json" };
    const device = opts.device === undefined ? till.token : opts.device;
    if (device) headers["x-device-token"] = device;
    if (who) headers.authorization = `Bearer ${till[who]}`;
    if (method !== "GET") headers["idempotency-key"] = opts.key ?? randomUUID();
    const request = new Request(`http://counter.test/api/counter/v1/${route}`, { method, headers, body: opts.body === undefined ? undefined : JSON.stringify(opts.body) });
    const response = await handleCounterRequest(db, request, route.split("?")[0].split("/"), { now: NOON, orderBaseUrl: "https://order.servana.test" });
    return { status: response.status, body: await response.json(), replayed: response.headers.get("idempotent-replayed") === "true" };
  };
  const data = (reply: Reply) => {
    if (reply.status !== 200) throw new Error(`HTTP ${reply.status}: ${JSON.stringify(reply.body.error)}`);
    return reply.body.data;
  };

  const sessionFor = async (token: string, email: string) => {
    const headers = { "content-type": "application/json", "x-device-token": token, "idempotency-key": randomUUID() };
    const request = new Request("http://counter.test/api/counter/v1/auth/login", { method: "POST", headers, body: JSON.stringify({ email, password: PASSWORD }) });
    const response = await handleCounterRequest(db, request, ["auth", "login"], { now: NOON, orderBaseUrl: null });
    return (await response.json()).data.sessionToken as string;
  };

  const member = async (merchantId: string, roleId: string, email: string) => {
    const user = await db.insertInto("users").values({ email, full_name: email, password_hash: await hashPassword(PASSWORD) }).returning("id").executeTakeFirstOrThrow();
    await db.insertInto("memberships").values({ user_id: user.id, merchant_id: merchantId, role_id: roleId, status: "active" }).execute();
  };

  const makeTill = async (merchantId: string, storeId: string, code: string, roleIds: { owner: string; kasir: string }, tag: string): Promise<Till> => {
    const device = await registerCounterDevice(db, { merchantId, storeId, code, name: code, cashier: false }, NOON);
    const owner = await sessionFor(device.deviceToken, `owner-${tag}@uji.test`);
    const kasir = await sessionFor(device.deviceToken, `kasir-${tag}@uji.test`);
    return { id: device.deviceId, token: device.deviceToken, owner, kasir };
  };

  const order = (till: Till, dishes: string[], extra: Record<string, unknown> = {}) =>
    call(till, "owner", "POST", "orders", {
      body: { id: randomUUID(), channel: "takeaway", items: dishes.map((dishId) => ({ id: randomUUID(), dishId, qty: 1 })), ...extra },
    });
  const jobsOf = (orderId: string) =>
    db
      .selectFrom("print_jobs as j")
      .innerJoin("print_stations as s", "s.id", "j.station_id")
      .select(["j.id", "j.station_id", "j.target_device_id", "j.is_unassigned", "j.status", "s.name as station"])
      .where("j.order_id", "=", orderId)
      .where("j.type", "=", "kitchen_ticket")
      .orderBy("s.name")
      .orderBy("j.target_device_id")
      .execute();

  beforeAll(async () => {
    const client = new Client({ connectionString: testDatabaseUrl });
    await client.connect();
    await client.query("DROP SCHEMA public CASCADE; CREATE SCHEMA public;");
    await migrate(client, path.join(process.cwd(), "db/migrations"));
    await client.query(await readFile(path.join(process.cwd(), "db/seeds/dev_nostro.sql"), "utf8"));
    await client.query("UPDATE merchant_settings SET require_phone = false");
    await client.query("INSERT INTO merchant_payment_methods (merchant_id, payment_method_code) SELECT id, 'cash_at_counter' FROM merchants ON CONFLICT DO NOTHING");
    await client.end();
    db = new Kysely<DB>({ dialect: new PostgresDialect({ pool: new Pool({ connectionString: testDatabaseUrl }) }) });

    // A cashier role that may sell and print, but not set up devices.
    const kasirRole = (await db.insertInto("roles").values({ merchant_id: MERCHANT, name: "Kasir uji" }).returning("id").executeTakeFirstOrThrow()).id;
    await db
      .insertInto("role_permissions")
      .values(["counter.access", "order.create", "payment.take", "shift.manage", "order.kitchen"].map((code) => ({ role_id: kasirRole, permission_code: code })))
      .execute();
    await member(MERCHANT, OWNER_ROLE, "owner-a@uji.test");
    await member(MERCHANT, kasirRole, "kasir-a@uji.test");
    await member(MERCHANT, OWNER_ROLE, "owner-b@uji.test");
    await member(MERCHANT, kasirRole, "kasir-b@uji.test");

    // The same merchant's second store, and another merchant with its own store.
    otherStore = (await db.insertInto("stores").values({ merchant_id: MERCHANT, code: "KMG", name: "Nostro Kemang" }).returning("id").executeTakeFirstOrThrow()).id;
    const lain = await db.insertInto("merchants").values({ name: "Kopi Lain", slug: "kopi-lain", status: "active" }).returning("id").executeTakeFirstOrThrow();
    await db.insertInto("merchant_settings").values({ merchant_id: lain.id }).execute();
    const lainStore = await db.insertInto("stores").values({ merchant_id: lain.id, code: "LN1", name: "Kopi Lain Satu" }).returning("id").executeTakeFirstOrThrow();
    const lainRole = (await db.insertInto("roles").values({ merchant_id: lain.id, name: "Pemilik" }).returning("id").executeTakeFirstOrThrow()).id;
    await db.insertInto("role_permissions").values(["counter.access", "device.manage"].map((code) => ({ role_id: lainRole, permission_code: code }))).execute();
    await member(lain.id, lainRole, "owner-c@uji.test");
    await member(lain.id, lainRole, "kasir-c@uji.test");

    // Stations as Studio sets them: Bar for the drinks, Dapur for the food; the Kasir station came with the store.
    const manager = { merchantId: MERCHANT, membershipId: null };
    station.bar = await savePrintStation(db, manager, { id: null, storeId: STORE, name: "Bar" });
    station.dapur = await savePrintStation(db, manager, { id: null, storeId: STORE, name: "Dapur" });
    station.kasir = (await db.selectFrom("print_stations").select("id").where("store_id", "=", STORE).where("is_cashier", "=", true).executeTakeFirstOrThrow()).id;
    otherStation = await savePrintStation(db, manager, { id: null, storeId: otherStore, name: "Bar Kemang" });
    foreignStation = await savePrintStation(db, { merchantId: lain.id, membershipId: null }, { id: null, storeId: lainStore.id, name: "Dapur Lain" });

    const minuman = (await db.insertInto("categories").values({ merchant_id: MERCHANT, name: "Minuman uji", sort_order: 90 }).returning("id").executeTakeFirstOrThrow()).id;
    const makanan = (await db.insertInto("categories").values({ merchant_id: MERCHANT, name: "Makanan uji", sort_order: 91 }).returning("id").executeTakeFirstOrThrow()).id;
    for (const [name, category] of [["Kopi uji", minuman], ["Nasi uji", makanan], ["Roti uji", null]] as const) {
      dish[name] = (await db.insertInto("dishes").values({ merchant_id: MERCHANT, name, base_price: 20_000 }).returning("id").executeTakeFirstOrThrow()).id;
      if (category) await db.insertInto("category_dishes").values({ category_id: category, dish_id: dish[name], sort_order: 0 }).execute();
    }
    await setStationRoutes(db, manager, STORE, station.bar, [minuman], []);
    await setStationRoutes(db, manager, STORE, station.dapur, [makanan], []);
    await db.updateTable("store_channels").set({ payment_timing: "pay_at_counter", is_enabled: true }).where("store_id", "=", STORE).where("channel", "=", "takeaway").execute();

    const roles = { owner: OWNER_ROLE, kasir: kasirRole };
    tillA = await makeTill(MERCHANT, STORE, "POS-A", roles, "a");
    tillB = await makeTill(MERCHANT, STORE, "POS-B", roles, "b");
    foreign = await makeTill(lain.id, lainStore.id, "POS-C", { owner: lainRole, kasir: lainRole }, "c");
    await call(tillA, "owner", "POST", "shifts", { body: { id: randomUUID(), openingCash: 0 } });
  });

  afterAll(async () => {
    await db?.destroy();
  });

  const held = async (till: Till) =>
    (await db.selectFrom("device_print_stations").select("station_id").where("device_id", "=", till.id).execute()).map((r) => r.station_id).sort();

  it("lets only a role with device.manage set the stations a device holds, and only stations of its own store", async () => {
    const body = { stationIds: [station.kasir, station.dapur] };
    expect((await call(tillA, null, "PUT", "device/stations", { body })).status).toBe(401);
    expect((await call(tillA, "owner", "PUT", "device/stations", { body, device: null })).status).toBe(401);
    const forbidden = await call(tillA, "kasir", "PUT", "device/stations", { body });
    expect(forbidden.status).toBe(403);
    expect(await held(tillA)).toEqual([]);

    const set = await call(tillA, "owner", "PUT", "device/stations", { body });
    expect(data(set)).toMatchObject({ heldStationIds: expect.arrayContaining([station.kasir, station.dapur]) });
    expect(await held(tillA)).toEqual([station.kasir, station.dapur].sort());
    // The same request again is answered from the first one.
    const key = randomUUID();
    data(await call(tillA, "owner", "PUT", "device/stations", { body, key }));
    expect((await call(tillA, "owner", "PUT", "device/stations", { body, key })).replayed).toBe(true);

    // A station of another store of the merchant, of another merchant, one that is not there, or a bad id:
    // refused, and what the device held stays.
    for (const stationId of [otherStation, foreignStation, randomUUID()]) {
      const refused = await call(tillA, "owner", "PUT", "device/stations", { body: { stationIds: [station.kasir, stationId] } });
      expect(refused.status, stationId).toBe(404);
    }
    expect((await call(tillA, "owner", "PUT", "device/stations", { body: { stationIds: ["bukan-uuid"] } })).status).toBe(400);
    expect((await call(tillA, "owner", "PUT", "device/stations", { body: {} })).status).toBe(400);
    expect(await held(tillA)).toEqual([station.kasir, station.dapur].sort());
    // The other merchant's manager cannot hold Nostro's stations either, and nothing of theirs leaked in.
    expect((await call(foreign, "owner", "PUT", "device/stations", { body: { stationIds: [station.kasir] } })).status).toBe(404);
    expect(await held(foreign)).toEqual([]);

    // Changing the list replaces it, and an empty list takes the device off every station.
    data(await call(tillA, "owner", "PUT", "device/stations", { body: { stationIds: [station.kasir, station.bar, station.dapur, station.kasir] } }));
    expect(await held(tillA)).toEqual([station.kasir, station.bar, station.dapur].sort());
    const audit = await db.selectFrom("settings_audit_log").select(["changed_via", "device_id"]).where("table_name", "=", "device_print_stations").where("merchant_id", "=", MERCHANT).execute();
    expect(audit.length).toBeGreaterThan(0);
    expect(audit.every((a) => a.changed_via === "console" && a.device_id === tillA.id)).toBe(true);
  });

  it("hands the device its stations, with their assignments, in the sync snapshot and nothing of other stores", async () => {
    const snapshot = data(await call(tillA, "kasir", "GET", "sync/pull"));
    expect(snapshot.printStations.heldStationIds.slice().sort()).toEqual([station.kasir, station.bar, station.dapur].sort());
    const names = snapshot.printStations.stations.map((s: { name: string }) => s.name).sort();
    expect(names).toEqual(["Bar", "Dapur", "Kasir"]);
    const bar = snapshot.printStations.stations.find((s: { name: string }) => s.name === "Bar");
    expect(bar).toMatchObject({ isCashier: false, dishIds: [] });
    expect(bar.categoryIds).toHaveLength(1);
    expect(snapshot.printers).toBeUndefined();
    const lain = data(await call(foreign, "kasir", "GET", "sync/pull"));
    expect(lain.printStations.stations.map((s: { name: string }) => s.name).sort()).toEqual(["Dapur Lain", "Kasir"]);
    expect(lain.printStations.heldStationIds).toEqual([]);
  });

  it("splits an order by station, puts items without one on the TANPA STATION slip at the Kasir, and never twice", async () => {
    const reply = data(await order(tillA, [dish["Kopi uji"], dish["Nasi uji"], dish["Roti uji"]]));
    const orderId = reply.order.id as string;
    expect(reply.unassignedItemIds).toHaveLength(1);
    expect(reply.unroutedItemIds).toEqual([]);
    const jobs = await jobsOf(orderId);
    expect(jobs.map((j) => [j.station, j.is_unassigned, j.target_device_id])).toEqual([
      ["Bar", false, tillA.id],
      ["Dapur", false, tillA.id],
      ["Kasir", true, tillA.id],
    ]);
    const slip = reply.printJobs.find((j: { isUnassigned: boolean }) => j.isUnassigned);
    expect(slip.document).toMatchObject({ station: "TANPA STATION", items: [{ name: "Roti uji" }] });
    // Counter marks the order card, from the order's own slip.
    expect(data(await call(tillA, "kasir", "GET", `orders/${orderId}`))).toMatchObject({ noStation: true });
    expect(data(await call(tillA, "kasir", "GET", "orders?scope=today")).find((o: { id: string }) => o.id === orderId)).toMatchObject({ noStation: true });

    // Asked again, however often and at once: the same jobs, none more.
    await Promise.all([1, 2, 3].map(() => call(tillA, "kasir", "POST", `orders/${orderId}/print-kitchen`, { body: {} })));
    expect((await jobsOf(orderId)).map((j) => j.id).sort()).toEqual(jobs.map((j) => j.id).sort());
    // The database refuses the same send for the same station and device as well.
    const first = await db.selectFrom("print_jobs").select(["station_id", "target_device_id", "dedupe_key", "store_id", "type"]).where("id", "=", jobs[0].id).executeTakeFirstOrThrow();
    expect(first.dedupe_key).toBeTruthy();
    await expect(db.insertInto("print_jobs").values({ ...first, document: {} as never }).execute()).rejects.toThrow(/print_jobs_dedupe_uq/);
    // An order with only items that have a station has no slip and no mark.
    const clean = data(await order(tillA, [dish["Kopi uji"]]));
    expect(clean.unassignedItemIds).toEqual([]);
    expect((await jobsOf(clean.order.id)).map((j) => j.station)).toEqual(["Bar"]);
    expect(data(await call(tillA, "kasir", "GET", `orders/${clean.order.id}`)).noStation).toBeFalsy();
  });

  it("prints one ordinary ticket at the Kasir while the store has assigned nothing, and the slip starts with the first assignment", async () => {
    const saved = await db.selectFrom("print_station_routes").selectAll().where("store_id", "=", STORE).execute();
    await db.deleteFrom("print_station_routes").where("store_id", "=", STORE).execute();
    try {
      const zero = data(await order(tillA, [dish["Kopi uji"], dish["Roti uji"]]));
      expect(zero.unassignedItemIds).toEqual([]);
      const jobs = await jobsOf(zero.order.id);
      expect(jobs.map((j) => [j.station, j.is_unassigned])).toEqual([["Kasir", false]]);
      const [ticket] = zero.printJobs;
      expect(ticket.document.station).toBe("Kasir");
      expect(ticket.document.unassigned).toBeUndefined();
      expect(ticket.document.items.map((i: { name: string }) => i.name).sort()).toEqual(["Kopi uji", "Roti uji"]);
      expect(data(await call(tillA, "kasir", "GET", `orders/${zero.order.id}`)).noStation).toBeFalsy();

      // One assignment: the items without a station are told apart from then on.
      await db.insertInto("print_station_routes").values(saved.filter((r) => r.station_id === station.bar)).execute();
      const one = data(await order(tillA, [dish["Kopi uji"], dish["Roti uji"]]));
      expect(one.unassignedItemIds).toHaveLength(1);
      expect((await jobsOf(one.order.id)).map((j) => [j.station, j.is_unassigned])).toEqual([["Bar", false], ["Kasir", true]]);
      expect(data(await call(tillA, "kasir", "GET", `orders/${one.order.id}`)).noStation).toBe(true);
    } finally {
      await db.deleteFrom("print_station_routes").where("store_id", "=", STORE).execute();
      await db.insertInto("print_station_routes").values(saved).execute();
      await db.updateTable("print_jobs").set({ status: "cancelled" }).where("store_id", "=", STORE).where("status", "=", "queued").execute();
    }
  });

  it("prints on every device that holds the station, and a device sees and claims only its own jobs", async () => {
    // Till B also holds the Bar: a drink prints at both on purpose.
    data(await call(tillB, "owner", "PUT", "device/stations", { body: { stationIds: [station.bar] } }));
    const reply = data(await order(tillA, [dish["Kopi uji"], dish["Nasi uji"]]));
    const jobs = await jobsOf(reply.order.id);
    expect(jobs.map((j) => [j.station, j.target_device_id])).toEqual(
      [["Bar", tillA.id], ["Bar", tillB.id], ["Dapur", tillA.id]].sort((a, b) => String(a[0]).localeCompare(String(b[0])) || String(a[1]).localeCompare(String(b[1]))),
    );
    const forB = jobs.find((j) => j.target_device_id === tillB.id)!;
    const forA = jobs.find((j) => j.station === "Bar" && j.target_device_id === tillA.id)!;
    const listedB = data(await call(tillB, "kasir", "GET", "print-jobs")).map((j: { id: string }) => j.id);
    expect(listedB).toContain(forB.id);
    expect(listedB).not.toContain(forA.id);
    const refused = await call(tillB, "kasir", "POST", `print-jobs/${forA.id}/claim`);
    expect(refused.status).toBe(422);
    expect(refused.body.error?.details).toMatchObject({ reason: "device_elsewhere" });
    expect(data(await call(tillB, "kasir", "POST", `print-jobs/${forB.id}/claim`))).toMatchObject({ claimed: true });
    // A device that holds no station of a job does not see it, and the other merchant's never does.
    const lain = data(await call(foreign, "kasir", "GET", "print-jobs"));
    expect(lain).toEqual([]);
    expect((await call(foreign, "kasir", "POST", `print-jobs/${forA.id}/claim`)).status).toBe(404);
    // Settle what this test queued, so it is not in the way of the next.
    for (const job of jobs) await db.updateTable("print_jobs").set({ status: "cancelled" }).where("id", "=", job.id).execute();
  });

  it("makes one job for no device in particular when nobody holds the station, which a holder may take", async () => {
    data(await call(tillA, "owner", "PUT", "device/stations", { body: { stationIds: [station.kasir, station.bar] } }));
    data(await call(tillB, "owner", "PUT", "device/stations", { body: { stationIds: [] } }));
    const reply = data(await order(tillA, [dish["Nasi uji"]]));
    const [job] = await jobsOf(reply.order.id);
    expect(job).toMatchObject({ station: "Dapur", target_device_id: null });
    // Not listed for a device that does not hold the Dapur; listed once one does.
    expect(data(await call(tillB, "kasir", "GET", "print-jobs")).map((j: { id: string }) => j.id)).not.toContain(job.id);
    data(await call(tillB, "owner", "PUT", "device/stations", { body: { stationIds: [station.dapur] } }));
    expect(data(await call(tillB, "kasir", "GET", "print-jobs")).map((j: { id: string }) => j.id)).toContain(job.id);
    expect(data(await call(tillB, "kasir", "POST", `print-jobs/${job.id}/claim`))).toMatchObject({ claimed: true });
    await db.updateTable("print_jobs").set({ status: "cancelled" }).where("id", "=", job.id).execute();
  });

  it("keeps the stations an item was given when the order was made, for a reprint after the assignment changed", async () => {
    data(await call(tillB, "owner", "PUT", "device/stations", { body: { stationIds: [] } }));
    data(await call(tillA, "owner", "PUT", "device/stations", { body: { stationIds: [station.kasir, station.bar, station.dapur] } }));
    const reply = data(await order(tillA, [dish["Kopi uji"]]));
    const orderId = reply.order.id as string;
    const item = await db.selectFrom("order_items").select(["id", "print_station_ids"]).where("order_id", "=", orderId).where("depth", "=", 0).executeTakeFirstOrThrow();
    expect(item.print_station_ids).toEqual([station.bar]);
    // Studio moves coffee to the Dapur.
    const manager = { merchantId: MERCHANT, membershipId: null };
    await setStationRoutes(db, manager, STORE, station.bar, [], []);
    await setStationRoutes(db, manager, STORE, station.dapur, [], [dish["Kopi uji"]]);
    expect((await db.selectFrom("order_items").select("print_station_ids").where("id", "=", item.id).executeTakeFirstOrThrow()).print_station_ids).toEqual([station.bar]);
    const again = data(await call(tillA, "kasir", "POST", `orders/${orderId}/print-kitchen`, { body: { reprint: true } }));
    expect(again.jobs.map((j: { station: { name: string } }) => j.station.name)).toEqual(["Bar"]);
    // A new order follows the new assignment.
    const later = data(await order(tillA, [dish["Kopi uji"]]));
    expect((await jobsOf(later.order.id)).map((j) => j.station)).toEqual(["Dapur"]);
  });

  it("scopes every station, route, hold and job to the merchant and the store", async () => {
    const rows = await db
      .selectFrom("print_jobs as j")
      .innerJoin("print_stations as s", "s.id", "j.station_id")
      .innerJoin("stores as st", "st.id", "j.store_id")
      .select(["j.store_id as jobStore", "s.store_id as stationStore", "s.merchant_id as stationMerchant", "st.merchant_id as storeMerchant"])
      .execute();
    expect(rows.length).toBeGreaterThan(0);
    expect(rows.every((r) => r.jobStore === r.stationStore && r.stationMerchant === r.storeMerchant)).toBe(true);
    const routes = await db.selectFrom("print_station_routes as r").innerJoin("print_stations as s", "s.id", "r.station_id").select(["r.store_id", "s.store_id as sStore", "r.merchant_id", "s.merchant_id as sMerchant"]).execute();
    expect(routes.every((r) => r.store_id === r.sStore && r.merchant_id === r.sMerchant)).toBe(true);
    // The database itself refuses a device holding a station of another store.
    await expect(
      db.insertInto("device_print_stations").values({ merchant_id: MERCHANT, store_id: STORE, device_id: tillA.id, station_id: otherStation }).execute(),
    ).rejects.toThrow(/device_print_stations/);
    // Another store of the merchant has its own Kasir station and nothing of this store's.
    const kemang = await db.selectFrom("print_stations").select(["name", "is_cashier"]).where("store_id", "=", otherStore).orderBy("name").execute();
    expect(kemang).toEqual([{ name: "Bar Kemang", is_cashier: false }, { name: "Kasir", is_cashier: true }]);
  });
});
