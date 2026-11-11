import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { Kysely, PostgresDialect } from "kysely";
import { Client, Pool } from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { nostroMenuGroups } from "@/lib/catalog/fixture";
import { isLiveTopic, type LiveTopic } from "@/lib/counter/live-protocol";
import { migrate } from "@/server/db/migrations";
import type { DB } from "@/server/db/types";

vi.mock("server-only", () => ({}));

const { CounterLive } = await import("@/lib/counter/live");
const { hashPassword } = await import("@/server/auth/password");
const { registerCounterDevice } = await import("./counter-device");
const { handleCounterRequest } = await import("@/server/counter/http");
const { startLiveServer } = await import("@/server/counter/live");
const { parseGuestOrderInput, placeGuestOrder, quoteGuestOrder } = await import("@/server/order/place");
const { TableServiceError, getTableService, requestTableService } = await import("@/server/order/table-service");
const { loadOrderPage } = await import("@/server/order/menu");

/*
 * Guests calling a waiter and asking for the bill from the table (issue #103), against PostgreSQL on
 * Nostro Cafe's menu from the dev seed: the guest side (table QR checks, store switches, rate limit,
 * one open request per table and type, the open bill a guest may read), Servana Counter's list and
 * "Selesai", the live topic, and a second merchant that must see none of it.
 *
 * Runs only with a disposable database: TEST_DATABASE_URL=postgres://... npm test
 */
const testDatabaseUrl = process.env.TEST_DATABASE_URL;

const MERCHANT = "4e0d0000-0000-4000-8000-000000000001";
const STORE = "4e0d0000-0000-4000-8000-000000000101";
const OWNER_ROLE = "4e0d0000-0000-4000-8000-000000000201";
const SLUG = "nostro-cafe";
const NOON = new Date("2026-09-26T12:00:00+07:00");
const PASSWORD = "kasir-nostro-2026";
const TABLE_1 = { kind: "table", qrToken: "dev-table-1" } as const;
const TABLE_2 = { kind: "table", qrToken: "dev-table-2" } as const;
const OTHER_TABLE = { kind: "table", qrToken: "lain-meja-1" } as const;

const minutes = (n: number) => new Date(NOON.getTime() + n * 60_000);
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

// JSON answers are read loosely here; the assertions are the type check.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Loose = any;

describe.skipIf(!testDatabaseUrl)("table service requests against PostgreSQL", () => {
  let db: Kysely<DB>;
  const dish: Record<string, string> = {};
  let sugarLess = "";
  let otherMerchant = "";
  let otherStore = "";
  const devices: Record<string, { deviceToken: string; sessionToken: string }> = {};

  const setDineIn = (values: Partial<{ payment_timing: string; dine_in_mode: string; call_waiter_enabled: boolean; request_bill_enabled: boolean }>, store = STORE) =>
    db.updateTable("store_channels").set(values).where("store_id", "=", store).where("channel", "=", "dine_in").execute();

  const errorOf = async (promise: Promise<unknown>) => {
    try {
      await promise;
    } catch (error) {
      if (error instanceof TableServiceError) return error;
      throw error;
    }
    throw new Error("expected a TableServiceError");
  };

  const counter = async (who: string, method: string, route: string, body?: unknown) => {
    const headers: Record<string, string> = { "content-type": "application/json", "x-device-token": devices[who].deviceToken, authorization: `Bearer ${devices[who].sessionToken}` };
    if (method !== "GET") headers["idempotency-key"] = randomUUID();
    const request = new Request(`http://counter.test/api/counter/v1/${route}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
    const response = await handleCounterRequest(db, request, route.split("/"), { now: minutes(30) });
    return { status: response.status, body: (await response.json()) as { data?: Loose; error?: { code: string } } };
  };

  /** Pairs a Counter device at the store and signs the user in on it. */
  async function counterDevice(key: string, merchantId: string, storeId: string, email: string) {
    const registered = await registerCounterDevice(db, { merchantId, storeId, code: `POS-${key}`, name: key }, NOON);
    const { deviceToken } = registered;
    const login = new Request("http://counter.test/api/counter/v1/auth/login", {
      method: "POST",
      headers: { "content-type": "application/json", "x-device-token": deviceToken },
      body: JSON.stringify({ email, password: PASSWORD }),
    });
    // Signed in now, not at NOON: the live socket checks the session against the real clock.
    const sessionToken = ((await (await handleCounterRequest(db, login, ["auth", "login"])).json()) as Loose).data.sessionToken;
    devices[key] = { deviceToken, sessionToken };
  }

  async function addUser(email: string, name: string, merchantId: string, roleId: string) {
    const user = await db.insertInto("users").values({ email, full_name: name, password_hash: await hashPassword(PASSWORD) }).returning("id").executeTakeFirstOrThrow();
    await db.insertInto("memberships").values({ user_id: user.id, merchant_id: merchantId, role_id: roleId, status: "active" }).execute();
  }

  beforeAll(async () => {
    const client = new Client({ connectionString: testDatabaseUrl });
    await client.connect();
    await client.query("DROP SCHEMA public CASCADE; CREATE SCHEMA public;");
    await migrate(client, path.join(process.cwd(), "db/migrations"));
    await client.query(await readFile(path.join(process.cwd(), "db/seeds/dev_nostro.sql"), "utf8"));
    // The till takes cash, so orders paid at the counter can be placed (review 5566249844 of #201).
    await client.query("INSERT INTO merchant_payment_methods (merchant_id, payment_method_code) SELECT id, 'cash_at_counter' FROM merchants ON CONFLICT DO NOTHING");
    // These suites are about the order, not the contact form: their takeaway guests leave the phone empty (#164 covers the requirement).
    await client.query("UPDATE merchant_settings SET require_phone = false");
    await client.end();
    db = new Kysely<DB>({ dialect: new PostgresDialect({ pool: new Pool({ connectionString: testDatabaseUrl }) }) });

    // Nostro's menu as the dev seed loads it.
    for (const [groupIndex, group] of nostroMenuGroups.entries()) {
      const cat = await db.insertInto("categories").values({ merchant_id: MERCHANT, name: `${group.section} · ${group.category}`, sort_order: groupIndex }).returning("id").executeTakeFirstOrThrow();
      for (const [itemIndex, [plu, dishName, price]] of group.items.entries()) {
        const row = await db.insertInto("dishes").values({ merchant_id: MERCHANT, name: dishName, base_price: price, plu }).returning("id").executeTakeFirstOrThrow();
        dish[dishName] ??= row.id;
        await db.insertInto("category_dishes").values({ category_id: cat.id, dish_id: row.id, sort_order: itemIndex }).execute();
      }
    }
    const modifier = await db.insertInto("dishes").values({ merchant_id: MERCHANT, name: "Less sugar", kind: "modifier" }).returning("id").executeTakeFirstOrThrow();
    const sugar = await db
      .insertInto("customization_groups")
      .values({ merchant_id: MERCHANT, parent_dish_id: dish["Kopi Susu Gula Aren"], name: "Gula", min_select: 0, max_select: 1, sort_order: 0 })
      .returning("id")
      .executeTakeFirstOrThrow();
    sugarLess = (
      await db.insertInto("customization_options").values({ merchant_id: MERCHANT, group_id: sugar.id, child_dish_id: modifier.id, price_delta: 0 }).returning("id").executeTakeFirstOrThrow()
    ).id;
    // Service on dine in, PB1 on everything, as Nostro sets them in Studio.
    await db
      .insertInto("charge_rules")
      .values([
        { merchant_id: MERCHANT, type: "service", code: "service", name: "Service 5%", sequence: 1, base: "subtotal", rate: "5.000", channels: ["dine_in"] },
        { merchant_id: MERCHANT, type: "tax", code: "pb1", name: "PB1 10%", sequence: 2, base: "running_total", rate: "10.000" },
      ])
      .execute();

    // Another merchant with its own table QR and the switches on.
    otherMerchant = (await db.insertInto("merchants").values({ name: "Kopi Lain", slug: "kopi-lain" }).returning("id").executeTakeFirstOrThrow()).id;
    await db.insertInto("merchant_settings").values({ merchant_id: otherMerchant }).execute();
    otherStore = (await db.insertInto("stores").values({ merchant_id: otherMerchant, code: "LN1", name: "Kopi Lain Senopati" }).returning("id").executeTakeFirstOrThrow()).id;
    await db
      .insertInto("store_channels")
      .values({ store_id: otherStore, channel: "dine_in", payment_timing: "open_bill", dine_in_mode: "table_qr", call_waiter_enabled: true, request_bill_enabled: true })
      .execute();
    await db.insertInto("dining_tables").values({ store_id: otherStore, code: "1", area: "Teras", qr_token: OTHER_TABLE.qrToken }).execute();

    // Counter staff: Budi (owner) and Dewi, who may sign in but not run tables; the other merchant's owner.
    const kitchenRole = (await db.insertInto("roles").values({ merchant_id: MERCHANT, name: "Dapur" }).returning("id").executeTakeFirstOrThrow()).id;
    await db.insertInto("role_permissions").values([{ role_id: kitchenRole, permission_code: "counter.access" }]).execute();
    const otherRole = (await db.insertInto("roles").values({ merchant_id: otherMerchant, name: "Owner" }).returning("id").executeTakeFirstOrThrow()).id;
    await db.insertInto("role_permissions").values(["counter.access", "table.manage"].map((code) => ({ role_id: otherRole, permission_code: code }))).execute();
    await addUser("budi@nostro.test", "Budi", MERCHANT, OWNER_ROLE);
    await addUser("dewi@nostro.test", "Dewi", MERCHANT, kitchenRole);
    await addUser("lina@kopilain.test", "Lina", otherMerchant, otherRole);
    await counterDevice("budi", MERCHANT, STORE, "budi@nostro.test");
    await counterDevice("dewi", MERCHANT, STORE, "dewi@nostro.test");
    await counterDevice("lina", otherMerchant, otherStore, "lina@kopilain.test");
  });

  beforeEach(async () => {
    await setDineIn({ payment_timing: "open_bill", dine_in_mode: "table_qr", call_waiter_enabled: true, request_bill_enabled: true });
  });

  afterAll(async () => {
    await db?.destroy();
  });

  it("tells the guest page what the table may ask for, only at a table QR", async () => {
    await setDineIn({ request_bill_enabled: false });
    const atTable = await loadOrderPage(db, SLUG, TABLE_1);
    expect(atTable?.entry.tableService).toEqual({ callWaiter: true, callStaff: true, requestBill: false, openBill: true });
    const takeaway = await loadOrderPage(db, SLUG, { kind: "store", storeCode: "TBT", channel: "takeaway" });
    expect(takeaway?.entry.tableService).toBeUndefined();
  });

  it("shows «Panggil staf» only at a table, with «Panggil pelayan» on and the Studio switch on (ROB-01d)", async () => {
    const setSwitch = (on: boolean | null) =>
      on === null
        ? db.deleteFrom("robot_store_settings").where("store_id", "=", STORE).execute()
        : db
            .insertInto("robot_store_settings")
            .values({ merchant_id: MERCHANT, store_id: STORE, call_staff_enabled: on })
            .onConflict((oc) => oc.columns(["merchant_id", "store_id"]).doUpdateSet({ call_staff_enabled: on }))
            .execute();
    const read = async (qr: typeof TABLE_1 | typeof OTHER_TABLE) => {
      const slug = qr === OTHER_TABLE ? "kopi-lain" : SLUG;
      return {
        page: (await loadOrderPage(db, slug, qr))?.entry.tableService?.callStaff,
        live: (await getTableService(db, slug, qr, minutes(Math.random() * 1000))).callStaff,
      };
    };
    // (service on, switch on or no row) -> shown, from the page and from the live read the chat makes.
    for (const on of [true, null]) {
      await setSwitch(on);
      expect(await read(TABLE_1)).toEqual({ page: true, live: true });
    }
    // The Studio switch off: no button although the table can call a waiter.
    await setSwitch(false);
    expect(await read(TABLE_1)).toEqual({ page: false, live: false });
    expect((await getTableService(db, SLUG, TABLE_1, minutes(2000))).callWaiter).toBe(true);
    // Switch on but «Panggil pelayan» off: the call could not be sent, so no button.
    await setSwitch(true);
    await setDineIn({ call_waiter_enabled: false });
    expect(await read(TABLE_1)).toEqual({ page: false, live: false });
    // Switch on but not a table QR mode: no table service at all.
    await setDineIn({ call_waiter_enabled: true, request_bill_enabled: false, payment_timing: "pay_at_counter", dine_in_mode: "counter" });
    expect((await errorOf(getTableService(db, SLUG, TABLE_1, minutes(3000)))).code).toBe("disabled");
    // Another merchant's store with its switch off changes nothing here, and its own table reads off.
    await setSwitch(null);
    await setDineIn({ dine_in_mode: "table_qr" });
    await db.insertInto("robot_store_settings").values({ merchant_id: otherMerchant, store_id: otherStore, call_staff_enabled: false }).execute();
    expect(await read(TABLE_1)).toEqual({ page: true, live: true });
    expect(await read(OTHER_TABLE)).toEqual({ page: false, live: false });
    await db.deleteFrom("robot_store_settings").where("store_id", "=", otherStore).execute();
  });

  it("refuses a request without a table QR, with an unknown, switched-off or other merchant's QR", async () => {
    expect((await errorOf(requestTableService(db, SLUG, { kind: "none" }, "call_waiter", NOON))).code).toBe("table_required");
    expect((await errorOf(requestTableService(db, SLUG, { kind: "store", storeCode: "TBT", channel: "takeaway" }, "call_waiter", NOON))).code).toBe(
      "table_required",
    );
    expect((await errorOf(requestTableService(db, SLUG, { kind: "table", qrToken: "tidak-ada" }, "call_waiter", NOON))).code).toBe("table_unavailable");
    // Kopi Lain's table QR opened on Nostro's link does not ring either merchant.
    expect((await errorOf(requestTableService(db, SLUG, OTHER_TABLE, "call_waiter", NOON))).code).toBe("table_unavailable");
    expect((await errorOf(requestTableService(db, "tidak-ada", TABLE_1, "call_waiter", NOON))).code).toBe("not_found");
    await db.updateTable("dining_tables").set({ is_active: false }).where("qr_token", "=", TABLE_2.qrToken).execute();
    try {
      expect((await errorOf(requestTableService(db, SLUG, TABLE_2, "call_waiter", NOON))).code).toBe("table_unavailable");
      expect((await errorOf(getTableService(db, SLUG, TABLE_2))).code).toBe("table_unavailable");
    } finally {
      await db.updateTable("dining_tables").set({ is_active: true }).where("qr_token", "=", TABLE_2.qrToken).execute();
    }
    expect((await errorOf(requestTableService(db, SLUG, TABLE_1, "order_food" as never, NOON))).code).toBe("invalid_input");
    expect(await db.selectFrom("table_service_requests").select("id").execute()).toEqual([]);
  });

  it("refuses a request the store has switched off, and both at a counter dine-in store", async () => {
    await setDineIn({ call_waiter_enabled: false });
    expect((await errorOf(requestTableService(db, SLUG, TABLE_1, "call_waiter", NOON))).code).toBe("disabled");
    await setDineIn({ call_waiter_enabled: true, request_bill_enabled: false });
    const refused = await errorOf(requestTableService(db, SLUG, TABLE_1, "request_bill", NOON));
    expect(refused).toMatchObject({ code: "disabled", status: 403 });
    // Switched on but the store takes dine in at the counter: no table to send staff to.
    await setDineIn({ request_bill_enabled: true, payment_timing: "pay_at_counter", dine_in_mode: "counter" });
    expect((await errorOf(requestTableService(db, SLUG, TABLE_1, "call_waiter", NOON))).code).toBe("disabled");
    // Its table QR opens the store link (#139), so the table-service read is refused the same way.
    expect((await errorOf(getTableService(db, SLUG, TABLE_1))).code).toBe("disabled");
    expect(await db.selectFrom("table_service_requests").select("id").execute()).toEqual([]);
  });

  it("stores the guest's cleaned last message on a call, keeps it when a repeat has none, and ignores it on a bill request", async () => {
    const call = await requestTableService(db, SLUG, TABLE_1, "call_waiter", minutes(1), "Minta sendok, hubungi 0878 3213 2821");
    const note = () => db.selectFrom("table_service_requests").select("guest_note").where("id", "=", call.id).executeTakeFirstOrThrow();
    expect((await note()).guest_note).toBe("Minta sendok, hubungi •••");
    await requestTableService(db, SLUG, TABLE_1, "call_waiter", minutes(2));
    expect((await note()).guest_note).toBe("Minta sendok, hubungi •••");
    await requestTableService(db, SLUG, TABLE_1, "call_waiter", minutes(3), "kode OTP saya 1234");
    expect((await note()).guest_note).toBe("Minta sendok, hubungi •••");
    const bill = await requestTableService(db, SLUG, TABLE_1, "request_bill", minutes(3), "halo");
    expect((await db.selectFrom("table_service_requests").select("guest_note").where("id", "=", bill.id).executeTakeFirstOrThrow()).guest_note).toBeNull();
    // Later tests start from an empty table: this block has no beforeEach that clears the requests or the per-table rate count.
    await db.deleteFrom("table_service_requests").where("store_id", "=", STORE).execute();
    await db.deleteFrom("rate_events").where("kind", "=", "table_service_table").execute();
  });

  it("keeps one open request per table and type, and a new one after staff mark it done", async () => {
    const first = await requestTableService(db, SLUG, TABLE_1, "call_waiter", minutes(1));
    expect(first).toMatchObject({ type: "call_waiter", created: true });
    const again = await requestTableService(db, SLUG, TABLE_1, "call_waiter", minutes(2));
    expect(again).toMatchObject({ id: first.id, created: false, requestedAt: first.requestedAt });
    // Another type, and another table, are their own requests.
    const bill = await requestTableService(db, SLUG, TABLE_1, "request_bill", minutes(2));
    const table2 = await requestTableService(db, SLUG, TABLE_2, "call_waiter", minutes(3));
    expect(new Set([first.id, bill.id, table2.id]).size).toBe(3);

    const row = await db.selectFrom("table_service_requests").selectAll().where("id", "=", first.id).executeTakeFirstOrThrow();
    expect(row).toMatchObject({ merchant_id: MERCHANT, store_id: STORE, status: "open", request_count: 2, last_requested_at: minutes(2) });
    // Two requests at the same moment still make one.
    await Promise.all([requestTableService(db, SLUG, TABLE_2, "call_waiter", minutes(4)), requestTableService(db, SLUG, TABLE_2, "call_waiter", minutes(4))]);
    expect(await db.selectFrom("table_service_requests").select("request_count").where("id", "=", table2.id).executeTakeFirstOrThrow()).toEqual({ request_count: 3 });

    const guest = await getTableService(db, SLUG, TABLE_1);
    expect(guest.pending.map((p) => p.type)).toEqual(["call_waiter", "request_bill"]);
    expect(guest.table).toEqual({ code: "1", area: "Indoor" });

    const listed = await counter("budi", "GET", "service-requests");
    expect(listed.body.data.map((r: Loose) => [r.table.code, r.type, r.requestCount])).toEqual([
      ["1", "call_waiter", 2],
      ["1", "request_bill", 1],
      ["2", "call_waiter", 3],
    ]);

    await db.updateTable("table_service_requests").set({ guest_note: "Minta sendok" }).where("id", "=", first.id).execute();
    const done = await counter("budi", "POST", `service-requests/${first.id}/done`, {});
    expect(done.status).toBe(200);
    expect(done.body.data).toMatchObject({ id: first.id, status: "done", guestNote: null });
    const stored = await db.selectFrom("table_service_requests").selectAll().where("id", "=", first.id).executeTakeFirstOrThrow();
    expect(stored.resolved_at).not.toBeNull();
    expect(stored.resolved_by).not.toBeNull();
    expect(stored.resolved_device_id).not.toBeNull();
    // The guest's own words go when the call is closed (#1178).
    expect(stored.guest_note).toBeNull();
    // Marked done again from another till: no error, nothing changes.
    expect((await counter("budi", "POST", `service-requests/${first.id}/done`, {})).body.data).toMatchObject({ status: "done" });
    expect((await getTableService(db, SLUG, TABLE_1)).pending.map((p) => p.type)).toEqual(["request_bill"]);

    const next = await requestTableService(db, SLUG, TABLE_1, "call_waiter", minutes(5));
    expect(next).toMatchObject({ created: true });
    expect(next.id).not.toBe(first.id);
  });

  it("lets only staff who run tables mark a request done, and only at their own store", async () => {
    const open = (await counter("budi", "GET", "service-requests")).body.data as Loose[];
    const target = open[0];
    expect((await counter("dewi", "POST", `service-requests/${target.id}/done`, {})).status).toBe(403);
    // Kopi Lain's till sees none of Nostro's requests and cannot touch them.
    expect((await counter("lina", "GET", "service-requests")).body.data).toEqual([]);
    expect((await counter("lina", "POST", `service-requests/${target.id}/done`, {})).status).toBe(404);
    expect((await counter("budi", "POST", "service-requests/not-a-uuid/done", {})).status).toBe(400);
    const still = await db.selectFrom("table_service_requests").select("status").where("id", "=", target.id).executeTakeFirstOrThrow();
    expect(still.status).toBe("open");

    // Kopi Lain's own request stays on Kopi Lain's till.
    const theirs = await requestTableService(db, "kopi-lain", OTHER_TABLE, "call_waiter", minutes(6));
    expect((await counter("lina", "GET", "service-requests")).body.data.map((r: Loose) => r.id)).toEqual([theirs.id]);
    expect((await counter("budi", "GET", "service-requests")).body.data.map((r: Loose) => r.id)).not.toContain(theirs.id);
    expect((await counter("budi", "POST", `service-requests/${theirs.id}/done`, {})).status).toBe(404);
  });

  it("limits how often one table can ask, without holding back other tables", async () => {
    const later = new Date("2026-09-26T18:00:00+07:00");
    await db.updateTable("table_service_requests").set({ status: "done", resolved_at: later }).where("status", "=", "open").execute();
    for (let i = 0; i < 6; i++) await requestTableService(db, SLUG, TABLE_2, i % 2 ? "call_waiter" : "request_bill", later);
    const refused = await errorOf(requestTableService(db, SLUG, TABLE_2, "call_waiter", later));
    expect(refused).toMatchObject({ code: "rate_limited", status: 429 });
    // Table 1 still gets through, and table 2 again once the window has passed.
    expect(await requestTableService(db, SLUG, TABLE_1, "call_waiter", later)).toMatchObject({ type: "call_waiter" });
    expect(await requestTableService(db, SLUG, TABLE_2, "call_waiter", new Date(later.getTime() + 11 * 60_000))).toMatchObject({ type: "call_waiter" });
  });

  it("shows the guest the table's open bill without personal details, and marks it asked for", async () => {
    await db.updateTable("table_service_requests").set({ status: "done", resolved_at: NOON }).where("status", "=", "open").execute();
    expect((await getTableService(db, SLUG, TABLE_1)).bill).toBeNull();

    const round = async (items: Loose[], name: string) => {
      const input = parseGuestOrderInput({ idempotencyKey: randomUUID(), channel: "dine_in", items, customerName: name, expectedGrandTotal: 0 });
      input.expectedGrandTotal = (await quoteGuestOrder(db, SLUG, TABLE_1, input, NOON)).grandTotal;
      return (await placeGuestOrder(db, SLUG, TABLE_1, input, NOON)).order;
    };
    const first = await round(
      [{ dishId: dish["Kopi Susu Gula Aren"], qty: 2, note: null, options: [{ optionId: sugarLess, qty: 1, options: [] }] }],
      "Sari",
    );
    const second = await round([{ dishId: dish["Almond Chocolate Croissant"], qty: 1, note: null, options: [] }], "Rudi");

    const bill = (await getTableService(db, SLUG, TABLE_1)).bill!;
    expect(bill.status).toBe("open");
    expect(bill.rounds.map((r) => r.id)).toEqual([first.id, second.id]);
    // Each round is named by the order number the guest saw, not "#<queue number>" (#387).
    expect(bill.rounds.map((r) => r.label)).toEqual([first.orderNo, second.orderNo]);
    expect(bill.rounds[0].items).toEqual([{ name: "Kopi Susu Gula Aren", qty: 2, options: ["Less sugar"], lineTotal: first.subtotal }]);
    expect(bill.charges.map((c) => c.name)).toEqual(["Service 5%", "PB1 10%"]);
    expect(bill.subtotal).toBe(first.subtotal + second.subtotal);
    expect(bill.grandTotal).toBe(first.grandTotal + second.grandTotal);
    expect(bill.charges.reduce((sum, c) => sum + c.amount, 0)).toBe(bill.chargeTotal);
    expect(bill.includedCharges).toEqual([]);
    expect(bill.subtotal - bill.discountTotal + bill.chargeTotal + bill.roundingAmount).toBe(bill.grandTotal);
    expect(bill).toMatchObject({ paidTotal: 0, outstanding: bill.grandTotal });
    expect(JSON.stringify(bill)).not.toMatch(/Sari|Rudi/);

    // Asking for the bill marks the open bill as asked for, which Counter's table shows.
    const asked = await requestTableService(db, SLUG, TABLE_1, "request_bill", minutes(40));
    const session = await db.selectFrom("table_sessions").select(["id", "status"]).where("table_id", "=", (await db.selectFrom("dining_tables").select("id").where("qr_token", "=", TABLE_1.qrToken).executeTakeFirstOrThrow()).id).where("status", "in", ["open", "bill_requested"]).executeTakeFirstOrThrow();
    expect(session.status).toBe("bill_requested");
    expect((await db.selectFrom("table_service_requests").select("table_session_id").where("id", "=", asked.id).executeTakeFirstOrThrow()).table_session_id).toBe(session.id);

    // Part paid at the till: the guest sees what is paid and what is left.
    const method = await db.selectFrom("merchant_payment_methods").select("id").where("merchant_id", "=", MERCHANT).where("payment_method_code", "=", "qris").executeTakeFirstOrThrow();
    await db
      .insertInto("payments")
      .values({ table_session_id: session.id, merchant_payment_method_id: method.id, amount: 20_000, status: "paid", idempotency_key: randomUUID(), paid_at: minutes(41) })
      .execute();
    const paid = (await getTableService(db, SLUG, TABLE_1)).bill!;
    expect(paid).toMatchObject({ status: "bill_requested", paidTotal: 20_000, outstanding: bill.grandTotal - 20_000 });

    // Without open bill the page has no bill to show.
    await setDineIn({ payment_timing: "pay_at_counter" });
    expect((await getTableService(db, SLUG, TABLE_1)).bill).toBeNull();
  });

  it("tells the store's Counter devices at once, and no other store's", async () => {
    await db.updateTable("table_service_requests").set({ status: "done", resolved_at: NOON }).where("status", "=", "open").execute();
    expect(isLiveTopic("service")).toBe(true);
    const server = await startLiveServer({ db, connectionString: testDatabaseUrl!, port: 0, log: { info: () => undefined, warn: () => undefined } });
    const heard: Record<string, LiveTopic[]> = { budi: [], lina: [] };
    const states: Record<string, string> = {};
    const lives = ["budi", "lina"].map((who) => {
      const live = new CounterLive({
        url: `ws://127.0.0.1:${server.port}/live`,
        tokens: () => devices[who],
        onEvent: (topic) => heard[who].push(topic),
        onState: (state) => (states[who] = state),
      });
      live.start();
      return live;
    });
    try {
      for (let i = 0; i < 100 && (states.budi !== "live" || states.lina !== "live"); i++) await sleep(20);
      expect(states).toEqual({ budi: "live", lina: "live" });
      heard.budi.length = 0;
      heard.lina.length = 0;

      const sent = await requestTableService(db, SLUG, TABLE_2, "call_waiter", new Date("2026-09-27T12:00:00+07:00"));
      for (let i = 0; i < 100 && !heard.budi.includes("service"); i++) await sleep(20);
      expect(heard.budi).toContain("service");

      heard.budi.length = 0;
      await counter("budi", "POST", `service-requests/${sent.id}/done`, {});
      for (let i = 0; i < 100 && !heard.budi.includes("service"); i++) await sleep(20);
      expect(heard.budi).toContain("service");
      expect(heard.lina).not.toContain("service");
    } finally {
      for (const live of lives) live.stop();
      await server.close();
    }
  });

  it("lists a charge already inside the prices apart, so the bill's lines add up to its total", async () => {
    const pb1 = () => db.updateTable("charge_rules").where("merchant_id", "=", MERCHANT).where("code", "=", "pb1");
    await pb1().set({ is_inclusive: true }).execute();
    try {
      const input = parseGuestOrderInput({
        idempotencyKey: randomUUID(),
        channel: "dine_in",
        items: [{ dishId: dish["Almond Chocolate Croissant"], qty: 2, note: null, options: [] }],
        customerName: "Tari",
        expectedGrandTotal: 0,
      });
      input.expectedGrandTotal = (await quoteGuestOrder(db, SLUG, TABLE_2, input, NOON)).grandTotal;
      const order = (await placeGuestOrder(db, SLUG, TABLE_2, input, NOON)).order;

      const bill = (await getTableService(db, SLUG, TABLE_2)).bill!;
      // PB1 sits inside the prices: listed on its own, outside the sum. Service is added on top.
      expect(bill.charges.map((c) => c.name)).toEqual(["Service 5%"]);
      expect(bill.includedCharges.map((c) => c.name)).toEqual(["PB1 10%"]);
      expect(bill.includedCharges[0].amount).toBeGreaterThan(0);
      const shown = bill.charges.reduce((sum, c) => sum + c.amount, 0);
      expect(shown).toBe(bill.chargeTotal);
      expect(bill.subtotal - bill.discountTotal + shown + bill.roundingAmount).toBe(bill.grandTotal);
      expect(bill.grandTotal).toBe(order.grandTotal);
      // Before the fix the inclusive amount was in the added list and the lines overshot the total.
      expect(bill.subtotal - bill.discountTotal + shown + bill.includedCharges[0].amount + bill.roundingAmount).not.toBe(bill.grandTotal);
    } finally {
      await pb1().set({ is_inclusive: false }).execute();
    }
  });

  it("limits how often one table's page can read its requests and bill", async () => {
    const at = new Date("2026-09-27T09:00:00+07:00");
    const table = await db.selectFrom("dining_tables").select("id").where("qr_token", "=", TABLE_1.qrToken).executeTakeFirstOrThrow();
    // A full window of reads already made from table 1.
    await db
      .insertInto("rate_events")
      .values(Array.from({ length: 360 }, (_, i) => ({ kind: "table_service_read_table", subject: table.id, occurred_at: new Date(at.getTime() - i * 1000) })))
      .execute();
    expect(await errorOf(getTableService(db, SLUG, TABLE_1, at))).toMatchObject({ code: "rate_limited", status: 429 });
    // Table 2 reads as usual, and table 1 again once the window has passed.
    expect((await getTableService(db, SLUG, TABLE_2, at)).table.code).toBe("2");
    expect((await getTableService(db, SLUG, TABLE_1, new Date(at.getTime() + 11 * 60_000))).table.code).toBe("1");
  });
});
