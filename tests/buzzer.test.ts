import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { Kysely, PostgresDialect } from "kysely";
import { Client, Pool } from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { BUZZER_REQUIRED_MESSAGE, BUZZER_TAKEN_MESSAGE, buzzerStale, checkBuzzer } from "@/lib/ordering/buzzer";
import { migrate } from "@/server/db/migrations";
import type { DB } from "@/server/db/types";
import { FIELD_BY_KEY, parseSetting } from "@/server/settings/fields";

vi.mock("server-only", () => ({}));

const { GuestOrderError, GUEST_ORDER_SOURCES, getGuestOrder, parseGuestOrderInput, placeGuestOrder } = await import("@/server/order/place");
const { BuzzerError, changeOrderBuzzer, loadBuzzerRules } = await import("@/server/order/buzzer");
const { loadQueue } = await import("@/server/order/queue");
const { listStudioOrders } = await import("@/server/reports/orders");
const { parseOrderFilter } = await import("@/server/reports/filters");

describe("checkBuzzer (ADR-098)", () => {
  it("drops leading zeros, trims spaces and refuses 0, 00, letters and numbers above the store's range", () => {
    expect(checkBuzzer("05", "required", 99)).toEqual({ ok: true, value: 5 });
    expect(checkBuzzer(" 27 ", "required", 99)).toEqual({ ok: true, value: 27 });
    expect(checkBuzzer(99, "required", 99)).toEqual({ ok: true, value: 99 });
    for (const bad of ["0", "00", "100", "2a", "-3", "1.5", "123456789"]) {
      expect(checkBuzzer(bad, "required", 99)).toEqual({ ok: false, message: "Nomor harus antara 1 dan 99." });
    }
    // The range is the store's: 150 buzzers allow 150.
    expect(checkBuzzer("150", "optional", 150)).toEqual({ ok: true, value: 150 });
    expect(checkBuzzer("151", "optional", 150).ok).toBe(false);
  });

  it("asks for a number when required and lets a blank pass when optional", () => {
    expect(checkBuzzer("", "required", 99)).toEqual({ ok: false, message: BUZZER_REQUIRED_MESSAGE });
    expect(checkBuzzer("   ", "required", 99)).toEqual({ ok: false, message: "Masukkan nomor yang tertera di buzzer." });
    expect(checkBuzzer("", "optional", 99)).toEqual({ ok: true, value: null });
    expect(checkBuzzer(null, "optional", 99)).toEqual({ ok: true, value: null });
    // An optional number that is typed still has to be a valid one.
    expect(checkBuzzer("abc", "optional", 99).ok).toBe(false);
  });

  it("warns about an order that still holds its number after more than 12 hours, and only then", () => {
    const now = new Date("2026-11-05T12:00:00Z");
    const order = (status: string, placedAt: string, buzzerNumber: number | null = 27) => ({ status, placedAt: new Date(placedAt), buzzerNumber });
    expect(buzzerStale(order("preparing", "2026-11-05T00:30:00Z"), now)).toBe(false);
    expect(buzzerStale(order("preparing", "2026-11-04T23:59:00Z"), now)).toBe(true);
    // A finished order or one without a number holds nothing, however old.
    expect(buzzerStale(order("completed", "2026-11-04T23:59:00Z"), now)).toBe(false);
    expect(buzzerStale(order("preparing", "2026-11-04T23:59:00Z", null), now)).toBe(false);
  });

  it("keeps the two store settings inside their bounds", () => {
    expect(parseSetting(FIELD_BY_KEY.get("buzzer_mode")!, "required")).toEqual({ ok: true, value: "required" });
    expect(parseSetting(FIELD_BY_KEY.get("buzzer_mode")!, "wajib").ok).toBe(false);
    expect(parseSetting(FIELD_BY_KEY.get("buzzer_max")!, "99")).toEqual({ ok: true, value: 99 });
    expect(parseSetting(FIELD_BY_KEY.get("buzzer_max")!, "0").ok).toBe(false);
    expect(parseSetting(FIELD_BY_KEY.get("buzzer_max")!, "10000").ok).toBe(false);
  });
});

/*
 * Nomor buzzer against PostgreSQL: the checkout rules, the unique index, the guest and staff changes.
 * Runs only with a disposable database: TEST_DATABASE_URL=postgres://... npm test
 */
const testDatabaseUrl = process.env.TEST_DATABASE_URL;

const MERCHANT = "4e0d0000-0000-4000-8000-000000000001";
const STORE = "4e0d0000-0000-4000-8000-000000000101";
const STORE_2 = "4e0d0000-0000-4000-8000-000000000102";
const NOON = new Date("2026-09-26T12:00:00+07:00");
const TAKEAWAY = { kind: "store", storeCode: "TBT", channel: "takeaway" } as const;
const TAKEAWAY_2 = { kind: "store", storeCode: "TB2", channel: "takeaway" } as const;
const TABLE_1 = { kind: "table", qrToken: "dev-table-1" } as const;

describe.skipIf(!testDatabaseUrl)("nomor buzzer against PostgreSQL", () => {
  let db: Kysely<DB>;
  let dishId = "";
  let staffId = "";

  const setMode = (mode: string, max = 99, storeId: string | null = null) =>
    storeId
      ? db.updateTable("store_settings").set({ buzzer_mode: mode, buzzer_max: max }).where("store_id", "=", storeId).execute()
      : db.updateTable("merchant_settings").set({ buzzer_mode: mode, buzzer_max: max }).where("merchant_id", "=", MERCHANT).execute();

  const order = (extra: { buzzer?: string | number | null; key?: string; channel?: "dine_in" | "takeaway" } = {}) =>
    parseGuestOrderInput({
      idempotencyKey: extra.key ?? randomUUID(),
      channel: extra.channel ?? "takeaway",
      items: [{ dishId, qty: 1, note: null, options: [] }],
      customerName: "Sari",
      expectedGrandTotal: 25_000,
      ...(extra.buzzer === undefined ? {} : { buzzerNumber: extra.buzzer }),
    });

  const place = (extra: Parameters<typeof order>[0] = {}, entry: Parameters<typeof placeGuestOrder>[2] = TAKEAWAY) =>
    placeGuestOrder(db, "nostro-cafe", entry, order(extra), NOON);

  const errorOf = async (promise: Promise<unknown>) => {
    try {
      await promise;
    } catch (error) {
      if (error instanceof GuestOrderError || error instanceof BuzzerError) return error;
      throw error;
    }
    throw new Error("expected an error");
  };

  const guestChange = (orderId: string, raw: unknown, merchantId = MERCHANT) =>
    changeOrderBuzzer(db, { merchantId, orderId, raw, actor: { type: "customer" }, sources: GUEST_ORDER_SOURCES }, NOON);
  const staffChange = (orderId: string, raw: unknown, storeIds?: string[]) =>
    changeOrderBuzzer(db, { merchantId: MERCHANT, orderId, raw, actor: { type: "staff", membershipId: staffId }, ...(storeIds ? { storeIds } : {}) }, NOON);
  const setStatus = (orderId: string, status: string) => db.updateTable("orders").set({ status }).where("id", "=", orderId).execute();
  const logOf = (orderId: string) => db.selectFrom("order_status_history").select(["actor_type", "actor_id", "note"]).where("order_id", "=", orderId).orderBy("id").execute();

  beforeAll(async () => {
    const client = new Client({ connectionString: testDatabaseUrl });
    await client.connect();
    await client.query("DROP SCHEMA public CASCADE; CREATE SCHEMA public;");
    await migrate(client, path.join(process.cwd(), "db/migrations"));
    await client.query(await readFile(path.join(process.cwd(), "db/seeds/dev_nostro.sql"), "utf8"));
    await client.query("INSERT INTO merchant_payment_methods (merchant_id, payment_method_code) SELECT id, 'cash_at_counter' FROM merchants ON CONFLICT DO NOTHING");
    await client.query("UPDATE merchant_settings SET require_phone = false");
    await client.query(`INSERT INTO stores (id, merchant_id, code, name) VALUES ('${STORE_2}', '${MERCHANT}', 'TB2', 'Nostro Cafe Kemang')`);
    await client.query(`INSERT INTO store_channels (store_id, channel, payment_timing, dine_in_mode) VALUES
      ('${STORE_2}', 'dine_in', 'pay_at_counter', 'table_qr'), ('${STORE_2}', 'takeaway', 'pay_at_counter', NULL)`);
    await client.query("UPDATE store_channels SET payment_timing = 'pay_at_counter'");
    for (const store of [STORE, STORE_2]) {
      for (let day = 1; day <= 7; day++) {
        await client.query("INSERT INTO store_hours (store_id, day_of_week, open_time, close_time) VALUES ($1, $2, '07:00', '22:00')", [store, day]);
      }
    }
    await client.end();
    db = new Kysely<DB>({ dialect: new PostgresDialect({ pool: new Pool({ connectionString: testDatabaseUrl }) }) });
    dishId = (await db.insertInto("dishes").values({ merchant_id: MERCHANT, name: "Ice Americano", base_price: 25_000, plu: "IA1" }).returning("id").executeTakeFirstOrThrow()).id;
    const cat = await db.insertInto("categories").values({ merchant_id: MERCHANT, name: "Kopi", sort_order: 0 }).returning("id").executeTakeFirstOrThrow();
    await db.insertInto("category_dishes").values({ category_id: cat.id, dish_id: dishId, sort_order: 0 }).execute();
    const user = await db.insertInto("users").values({ email: "kasir@example.test", full_name: "Kasir Buzzer" }).returning("id").executeTakeFirstOrThrow();
    const role = await db.insertInto("roles").values({ merchant_id: MERCHANT, name: "Kasir" }).returning("id").executeTakeFirstOrThrow();
    staffId = (await db.insertInto("memberships").values({ merchant_id: MERCHANT, user_id: user.id, role_id: role.id, status: "active" }).returning("id").executeTakeFirstOrThrow()).id;
    await db.insertInto("store_settings").values({ store_id: STORE_2 }).onConflict((oc) => oc.doNothing()).execute();
  });

  beforeEach(async () => {
    // Every test starts with no open order holding a number, and the merchant asking for one.
    await db.updateTable("orders").set({ status: "cancelled" }).where("buzzer_number", "is not", null).execute();
    await db.updateTable("store_settings").set({ buzzer_mode: null, buzzer_max: null }).execute();
    await setMode("required");
  });

  afterAll(async () => {
    await db?.destroy();
  });

  it("is off by default and a store follows the merchant unless it has its own value", async () => {
    await setMode("off");
    expect(await loadBuzzerRules(db, MERCHANT, STORE)).toEqual({ mode: "off", max: 99 });
    await setMode("required", 50);
    await db.insertInto("store_settings").values({ store_id: STORE, buzzer_mode: "optional" }).onConflict((oc) => oc.column("store_id").doUpdateSet({ buzzer_mode: "optional" })).execute();
    expect(await loadBuzzerRules(db, MERCHANT, STORE)).toEqual({ mode: "optional", max: 50 });
    expect(await loadBuzzerRules(db, MERCHANT, STORE_2)).toEqual({ mode: "required", max: 50 });
    // A store of another merchant is never read through this merchant's id.
    expect(await loadBuzzerRules(db, randomUUID(), STORE)).toEqual({ mode: "off", max: 99 });
  });

  it("refuses a takeaway order without the number when it is required, and with one out of range", async () => {
    const blank = await errorOf(place({}));
    expect(blank).toMatchObject({ code: "invalid_input", message: "Masukkan nomor yang tertera di buzzer.", details: { field: "buzzerNumber" } });
    expect(await errorOf(place({ buzzer: "0" }))).toMatchObject({ code: "invalid_input", message: "Nomor harus antara 1 dan 99." });
    expect(await errorOf(place({ buzzer: "100" }))).toMatchObject({ code: "invalid_input", message: "Nomor harus antara 1 dan 99." });
    expect(await errorOf(place({ buzzer: "x7" }))).toMatchObject({ code: "invalid_input" });
  });

  it("saves the number without leading zeros and shows it on the guest's order", async () => {
    const { order: placed } = await place({ buzzer: " 07 " });
    expect(placed.buzzerNumber).toBe(7);
    expect((await getGuestOrder(db, MERCHANT, placed.id))?.buzzerNumber).toBe(7);
  });

  it("lets a blank pass when optional, but a typed number must still be free", async () => {
    await setMode("optional");
    const { order: none } = await place({});
    expect(none.buzzerNumber).toBeNull();
    await place({ buzzer: "12" });
    expect(await errorOf(place({ buzzer: "12" }))).toMatchObject({ code: "buzzer_taken", message: BUZZER_TAKEN_MESSAGE });
  });

  it("ignores and does not save a number when the switch is off", async () => {
    await setMode("off");
    const { order: placed } = await place({ buzzer: "9" });
    expect(placed.buzzerNumber).toBeNull();
    const row = await db.selectFrom("orders").select("buzzer_number").where("id", "=", placed.id).executeTakeFirstOrThrow();
    expect(row.buzzer_number).toBeNull();
  });

  it("does not ask for a number at a table QR and does not save one sent anyway", async () => {
    const { order: placed } = await place({ channel: "dine_in" }, TABLE_1);
    expect(placed.buzzerNumber).toBeNull();
    const sent = await place({ channel: "dine_in", buzzer: "5" }, TABLE_1);
    expect(sent.order.buzzerNumber).toBeNull();
  });

  it("holds one number per store for every open order, and frees it when the order is finished, cancelled, expired or refunded", async () => {
    const first = await place({ buzzer: "27" });
    expect(await errorOf(place({ buzzer: "27" }))).toMatchObject({ code: "buzzer_taken", status: 409, details: { field: "buzzerNumber" } });
    for (const status of ["pending_payment", "sent_to_pos", "pos_failed", "preparing", "ready"]) {
      await setStatus(first.order.id, status);
      expect(await errorOf(place({ buzzer: "27" })), status).toMatchObject({ code: "buzzer_taken" });
    }
    for (const status of ["completed", "cancelled", "expired", "refunded"]) {
      await setStatus(first.order.id, status);
      const next = await place({ buzzer: "27" });
      expect(next.order.buzzerNumber, status).toBe(27);
      await setStatus(next.order.id, "cancelled");
    }
  });

  it("scopes the number to its store: the same number is free at another store of the merchant", async () => {
    await place({ buzzer: "27" });
    const other = await place({ buzzer: "27" }, TAKEAWAY_2);
    expect(other.order.buzzerNumber).toBe(27);
  });

  it("lets only one of two checkouts racing for a number win; the other gets the message, not a server error", async () => {
    const results = await Promise.allSettled([place({ buzzer: "44" }), place({ buzzer: "44" })]);
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    const lost = results.find((r) => r.status === "rejected") as PromiseRejectedResult;
    expect(lost.reason).toBeInstanceOf(GuestOrderError);
    expect(lost.reason).toMatchObject({ code: "buzzer_taken" });
    const held = await db.selectFrom("orders").select("id").where("store_id", "=", STORE).where("buzzer_number", "=", 44).where("status", "<>", "cancelled").execute();
    expect(held).toHaveLength(1);
  });

  it("keeps idempotency: the same key returns the same order, also when the number has been taken since", async () => {
    const key = randomUUID();
    const first = await place({ buzzer: "31", key });
    const again = await place({ buzzer: "31", key });
    expect(again).toMatchObject({ created: false });
    expect(again.order.id).toBe(first.order.id);
    // Two taps of the same checkout racing: one order, no "number in use" for the second tap.
    const twinKey = randomUUID();
    const twins = await Promise.all([place({ buzzer: "32", key: twinKey }), place({ buzzer: "32", key: twinKey })]);
    expect(new Set(twins.map((t) => t.order.id)).size).toBe(1);
    // A different checkout wanting 31 is refused, and the first order still answers to its key.
    expect(await errorOf(place({ buzzer: "31" }))).toMatchObject({ code: "buzzer_taken" });
    expect((await place({ buzzer: "31", key })).order.id).toBe(first.order.id);
  });

  it("lets the guest change the number until the order is ready, three times at most, and logs each change", async () => {
    const { order: placed } = await place({ buzzer: "10" });
    expect(await guestChange(placed.id, "11")).toEqual({ buzzerNumber: 11 });
    expect(await guestChange(placed.id, "012")).toEqual({ buzzerNumber: 12 });
    expect(await guestChange(placed.id, "12")).toEqual({ buzzerNumber: 12 });
    expect(await guestChange(placed.id, "13")).toEqual({ buzzerNumber: 13 });
    expect(await errorOf(guestChange(placed.id, "14"))).toMatchObject({ code: "locked" });
    // The refused 4th try is logged once for staff, however often the guest presses it.
    expect(await errorOf(guestChange(placed.id, "15"))).toMatchObject({ code: "locked" });
    expect((await logOf(placed.id)).filter((row) => row.note?.includes("ditolak"))).toHaveLength(1);
    const log = await logOf(placed.id);
    const changes = log.filter((row) => row.note?.startsWith("Nomor buzzer diubah"));
    expect(changes.map((row) => row.note)).toEqual(["Nomor buzzer diubah: 10 menjadi 11", "Nomor buzzer diubah: 11 menjadi 12", "Nomor buzzer diubah: 12 menjadi 13"]);
    expect(changes.every((row) => row.actor_type === "customer")).toBe(true);
  });

  it("checks a guest's change like checkout: the range, a number in use, an order that is ready, another merchant's order", async () => {
    const mine = await place({ buzzer: "20" });
    const other = await place({ buzzer: "21" });
    expect(await errorOf(guestChange(mine.order.id, "21"))).toMatchObject({ code: "taken", message: BUZZER_TAKEN_MESSAGE });
    expect(await errorOf(guestChange(mine.order.id, "100"))).toMatchObject({ code: "invalid", message: "Nomor harus antara 1 dan 99." });
    expect(await errorOf(guestChange(mine.order.id, ""))).toMatchObject({ code: "invalid", message: BUZZER_REQUIRED_MESSAGE });
    expect(await errorOf(guestChange(mine.order.id, "22", randomUUID()))).toMatchObject({ code: "not_found" });
    expect((await getGuestOrder(db, MERCHANT, mine.order.id))?.buzzerNumber).toBe(20);
    await setStatus(other.order.id, "ready");
    expect(await errorOf(guestChange(other.order.id, "23"))).toMatchObject({ code: "locked" });
    await setStatus(other.order.id, "completed");
    expect(await errorOf(guestChange(other.order.id, "23"))).toMatchObject({ code: "locked" });
    // Nothing was written by the refused changes.
    expect(await logOf(mine.order.id)).toHaveLength(1);
  });

  it("keeps the number of an older order when the switch goes off, but the guest can no longer change it; staff still can", async () => {
    const { order: placed } = await place({ buzzer: "40" });
    await setMode("off");
    expect(await errorOf(guestChange(placed.id, "41"))).toMatchObject({ code: "locked" });
    expect((await getGuestOrder(db, MERCHANT, placed.id))?.buzzerNumber).toBe(40);
    expect(await staffChange(placed.id, "41")).toEqual({ buzzerNumber: 41 });
  });

  it("lets staff set, change and release a number at any open status and writes who did it", async () => {
    await setMode("optional");
    const { order: placed } = await place({});
    await setStatus(placed.id, "ready");
    expect(await staffChange(placed.id, "8")).toEqual({ buzzerNumber: 8 });
    expect(await staffChange(placed.id, "9")).toEqual({ buzzerNumber: 9 });
    expect(await staffChange(placed.id, "10")).toEqual({ buzzerNumber: 10 });
    expect(await staffChange(placed.id, "11")).toEqual({ buzzerNumber: 11 });
    expect(await staffChange(placed.id, "")).toEqual({ buzzerNumber: null });
    // Released: the order goes on without a number and the number is free for another order.
    expect((await place({ buzzer: "11" })).order.buzzerNumber).toBe(11);
    const log = await logOf(placed.id);
    expect(log.at(-1)).toMatchObject({ actor_type: "staff", actor_id: staffId, note: "Nomor buzzer dilepas (sebelumnya 11)" });
    expect(log.at(1)).toMatchObject({ note: "Nomor buzzer diubah: tanpa nomor menjadi 8" });
    await setStatus(placed.id, "completed");
    expect(await errorOf(staffChange(placed.id, "12"))).toMatchObject({ code: "locked" });
  });

  it("keeps a staff change inside the stores the staff member reaches", async () => {
    const { order: placed } = await place({ buzzer: "6" });
    expect(await errorOf(staffChange(placed.id, "7", [STORE_2]))).toMatchObject({ code: "not_found" });
    expect(await staffChange(placed.id, "7", [STORE])).toEqual({ buzzerNumber: 7 });
  });

  it("finds an order by its buzzer number in Studio's list, within the viewer's stores", async () => {
    const { order: placed } = await place({ buzzer: "73" });
    const filter = parseOrderFilter({ from: "2026-01-01", to: "2026-12-31", q: "73" }, "2026-09-26");
    const found = await listStudioOrders(db, { merchantId: MERCHANT, storeIds: null }, filter);
    expect(found.items.map((o) => o.id)).toContain(placed.id);
    expect(found.items.find((o) => o.id === placed.id)?.buzzerNumber).toBe(73);
    const hidden = await listStudioOrders(db, { merchantId: MERCHANT, storeIds: [STORE_2] }, filter);
    expect(hidden.items.map((o) => o.id)).not.toContain(placed.id);
  });

  it("never lets two open orders of a store hold the same number, whatever wrote them (the index, not the code)", async () => {
    const a = await place({ buzzer: "60" });
    const b = await place({ buzzer: "61" });
    await expect(db.updateTable("orders").set({ buzzer_number: 60 }).where("id", "=", b.order.id).execute()).rejects.toMatchObject({
      code: "23505",
      constraint: "orders_open_buzzer_uq",
    });
    expect(a.order.buzzerNumber).toBe(60);
  });
  it("lists on the queue screen only what the kitchen has, with the pager number or else the order's code, for 2 minutes after completion (ORD2-13b)", async () => {
    const queue = (storeId = STORE) => loadQueue(db, MERCHANT, storeId, "Asia/Jakarta", NOON);
    const a = await place({ buzzer: "27" });
    // Paid at the counter and not yet settled: the kitchen does not have it, so the screen does not show it (R-BZ-14).
    expect(await queue()).toEqual([]);
    await db.updateTable("orders").set({ kitchen_awaits_payment: false, status: "preparing" }).where("id", "=", a.order.id).execute();
    expect(await queue()).toEqual([{ label: "27", kind: "buzzer", column: "preparing", taken: false }]);
    await setStatus(a.order.id, "ready");
    expect(await queue()).toEqual([{ label: "27", kind: "buzzer", column: "ready", taken: false }]);
    // Another store of the merchant sees nothing of it.
    expect(await queue(STORE_2)).toEqual([]);
    // Completed: dimmed for 2 minutes, then gone, and its number is free for the next order.
    await db.updateTable("orders").set({ status: "completed", completed_at: new Date(NOON.getTime() - 60_000) }).where("id", "=", a.order.id).execute();
    expect(await queue()).toEqual([{ label: "27", kind: "buzzer", column: "ready", taken: true }]);
    await db.updateTable("orders").set({ completed_at: new Date(NOON.getTime() - 121_000) }).where("id", "=", a.order.id).execute();
    expect(await queue()).toEqual([]);
    // Never a cancelled, pending-payment, refunded or expired order; and nothing about the guest, only label, kind, column and taken.
    for (const status of ["cancelled", "pending_payment", "refunded", "expired"]) {
      await db.updateTable("orders").set({ status }).where("id", "=", a.order.id).execute();
      expect(await queue(), status).toEqual([]);
    }
  });

  it("shows the order's code, alone, for an order without a number", async () => {
    await setMode("optional");
    const a = await place({});
    await db.updateTable("orders").set({ kitchen_awaits_payment: false, status: "preparing" }).where("id", "=", a.order.id).execute();
    expect(await loadQueue(db, MERCHANT, STORE, "Asia/Jakarta", NOON)).toEqual([{ label: a.order.orderNo, kind: "code", column: "preparing", taken: false }]);
  });
  it("keeps the newest orders and drops the oldest when more are open than the screen holds", async () => {
    // Orders placed in the same test share one clock, so give each its own minute.
    for (const [minute, n] of ["31", "32", "33", "34"].entries()) {
      const o = await place({ buzzer: n });
      await db
        .updateTable("orders")
        .set({ kitchen_awaits_payment: false, status: n === "34" ? "ready" : "preparing", placed_at: new Date(NOON.getTime() + minute * 60_000) })
        .where("id", "=", o.order.id)
        .execute();
    }
    const shown = await loadQueue(db, MERCHANT, STORE, "Asia/Jakarta", NOON, 2);
    expect(shown.map((e) => e.label)).toEqual(["33", "34"]);
  });

  it("lists only orders placed within the last 12 hours, the limit included, and tells a shared code apart by its hour (ORD2-13b)", async () => {
    const HOUR = 3_600_000;
    // Orders other tests left behind (placed "now") are not the subject here.
    const shownA012 = async () => (await loadQueue(db, MERCHANT, STORE, "Asia/Jakarta", NOON)).filter((x) => x.label === "A012");
    await setMode("optional");
    // The code repeats every business day, so each order takes a day of its own.
    const at = async (placedAt: Date, businessDate: string) => {
      const o = await place({});
      await db.updateTable("orders").set({ kitchen_awaits_payment: false, status: "preparing", placed_at: placedAt, order_no: "A012", business_date: businessDate }).where("id", "=", o.order.id).execute();
    };
    await at(new Date(NOON.getTime() - 12 * HOUR - 1), "2026-01-01");
    expect(await shownA012()).toEqual([]);
    await at(new Date(NOON.getTime() - 12 * HOUR), "2026-01-02");
    expect(await shownA012()).toEqual([{ label: "A012", kind: "code", column: "preparing", taken: false }]);
    await at(new Date(NOON.getTime() - HOUR), "2026-01-03");
    expect((await shownA012()).map((x) => x.time)).toEqual(["00:00", "11:00"]);
    // A scheduled order booked long ago counts from its release.
    await at(new Date(NOON.getTime() - 20 * HOUR), "2026-01-04");
    const booked = await db.selectFrom("orders").select("id").where("placed_at", "=", new Date(NOON.getTime() - 20 * HOUR)).where("order_no", "=", "A012").executeTakeFirstOrThrow();
    await db.updateTable("orders").set({ scheduled_at: NOON, kitchen_release_at: new Date(NOON.getTime() - HOUR), kitchen_released_at: new Date(NOON.getTime() - HOUR) }).where("id", "=", booked.id).execute();
    expect((await shownA012()).length).toBe(3);
  });
});
