import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { Kysely, PostgresDialect } from "kysely";
import { Client, Pool } from "pg";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { migrate } from "@/server/db/migrations";
import type { DB } from "@/server/db/types";

vi.mock("server-only", () => ({}));

const { parseGuestOrderInput, placeGuestOrder, quoteGuestOrder } = await import("@/server/order/place");
const { createTestPass } = await import("@/server/order/test-orders");
const { registerCounterDevice } = await import("@/server/counter/auth");
const { handleCounterRequest } = await import("@/server/counter/http");
const { settle } = await import("@/server/counter/payments");
const { enqueueOrderPush, pushBlocker } = await import("@/server/pos/jobs");
const { queueKitchenTicketsForOrder } = await import("@/server/counter/printing");
const { hashPassword } = await import("@/server/auth/password");
const { getGuestOrder } = await import("@/server/order/place");
const { closeTableSession } = await import("@/server/counter/tables");
type CounterContext = import("@/server/counter/context").CounterContext;

/*
 * PM decision R-ORD-5-04 (#442, amending ADR-028): a guest order paid per order at the counter reaches
 * the kitchen only once Counter has it paid in full, as Counter's board already asks for the money
 * first (R-CTR-7-04). The settling payment gives it its kitchen tickets, its stock and recipe
 * deduction and its POS job, once. A table bill, a test order and an Rp0 order still go straight to
 * the kitchen. No POS is called: the jobs are only queued.
 * Runs only with a disposable database: TEST_DATABASE_URL=postgres://... npm test
 */
const testDatabaseUrl = process.env.TEST_DATABASE_URL;

const MERCHANT = "4e0d0000-0000-4000-8000-000000000001";
const STORE = "4e0d0000-0000-4000-8000-000000000101";
const OWNER_ROLE = "4e0d0000-0000-4000-8000-000000000201";
const NOON = new Date("2026-09-26T12:00:00+07:00");
const TAKEAWAY = { kind: "store", storeCode: "TBT", channel: "takeaway" } as const;
const TABLE = { kind: "table", qrToken: "dev-table-1" } as const;
const PASSWORD = "kasir-uji-2026";

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- JSON answers are read loosely; the assertions are the check
type Loose = any;

describe.skipIf(!testDatabaseUrl)("a guest order paid at the counter reaches the kitchen once it is paid (#442)", () => {
  let db: Kysely<DB>;
  let kopi = "";
  let air = "";
  let deviceId = "";
  let membershipId = "";
  let deviceToken = "";
  let session = "";

  const call = async (method: string, route: string, body?: unknown) => {
    const headers: Record<string, string> = { "content-type": "application/json", "x-device-token": deviceToken };
    if (session) headers.authorization = `Bearer ${session}`;
    if (method !== "GET") headers["idempotency-key"] = randomUUID();
    const request = new Request(`http://counter.test/api/counter/v1/${route}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
    const response = await handleCounterRequest(db, request, route.split("?")[0].split("/"), { now: NOON, orderBaseUrl: null });
    const json = (await response.json()) as { data?: Loose; error?: Loose };
    if (response.status !== 200) throw new Error(`HTTP ${response.status}: ${JSON.stringify(json.error)}`);
    return json.data;
  };
  const place = async (entry: typeof TAKEAWAY | { kind: "table"; qrToken: string }, dishId: string, total: number, options: { testToken?: string } = {}) => {
    const channel = entry.kind === "table" ? "dine_in" : "takeaway";
    const items = [{ dishId, qty: 2, note: null, options: [] }];
    expect((await quoteGuestOrder(db, "nostro-cafe", entry, { channel, items }, NOON, null, options.testToken ?? null)).grandTotal).toBe(total);
    const input = parseGuestOrderInput({ idempotencyKey: randomUUID(), channel, items, customerName: "Rina", expectedGrandTotal: total });
    return (await placeGuestOrder(db, "nostro-cafe", entry, input, NOON, options)).order.id;
  };
  const row = (id: string) => db.selectFrom("orders").selectAll().where("id", "=", id).executeTakeFirstOrThrow();
  const tickets = (id: string) => db.selectFrom("print_jobs").select("id").where("order_id", "=", id).where("type", "=", "kitchen_ticket").execute();
  const stock = (id: string) =>
    db.selectFrom("stock_movements as m").innerJoin("order_items as oi", "oi.id", "m.order_item_id").select(["m.type", "m.qty"]).where("oi.order_id", "=", id).execute();
  const ingredients = (id: string) => db.selectFrom("ingredient_movements").select(["type", "qty_milli"]).where("order_id", "=", id).execute();
  const posJobs = (id: string) => db.selectFrom("integration_jobs").select("id").where("entity_type", "=", "order").where("entity_id", "=", id).execute();
  const pay = (orderId: string, amount: number) => call("POST", "payments", { id: randomUUID(), orderId, method: "cash_at_counter", amount, tendered: amount });
  /** The same till, for calling `settle` directly as a racing confirmation would. */
  const till = (): CounterContext => ({
    db,
    device: { id: deviceId, code: "POS-01", name: "Kasir depan", storeId: STORE, storeCode: "TBT", storeName: "Tebet", timezone: "Asia/Jakarta", merchantId: MERCHANT } as CounterContext["device"],
    actor: { sessionId: null, membershipId, userId: null, fullName: "Budi", email: "budi@uji.test", roleName: "Owner", permissions: new Set(["order.create", "payment.take"]) } as unknown as CounterContext["actor"],
    now: NOON,
    at: NOON,
    offline: false,
    orderBaseUrl: null,
  });

  beforeAll(async () => {
    const client = new Client({ connectionString: testDatabaseUrl });
    await client.connect();
    await client.query("DROP SCHEMA public CASCADE; CREATE SCHEMA public;");
    await migrate(client, path.join(process.cwd(), "db/migrations"));
    await client.query(await readFile(path.join(process.cwd(), "db/seeds/dev_nostro.sql"), "utf8"));
    // A comp of the whole order needs no manager PIN here, so the test is about the release, not the approval.
    await client.query("UPDATE merchant_settings SET require_phone = false, discount_pin_over_percent = 100");
    await client.query("INSERT INTO merchant_payment_methods (merchant_id, payment_method_code) SELECT id, 'cash_at_counter' FROM merchants ON CONFLICT DO NOTHING");
    await client.end();
    db = new Kysely<DB>({ dialect: new PostgresDialect({ pool: new Pool({ connectionString: testDatabaseUrl }) }) });

    // A counted dish with a recipe, and a free one (an Rp0 order), both counted.
    kopi = (await db.insertInto("dishes").values({ merchant_id: MERCHANT, name: "Kopi Uji", base_price: 20_000, track_stock: true }).returning("id").executeTakeFirstOrThrow()).id;
    air = (await db.insertInto("dishes").values({ merchant_id: MERCHANT, name: "Air Uji", base_price: 0, track_stock: true }).returning("id").executeTakeFirstOrThrow()).id;
    const category = await db.insertInto("categories").values({ merchant_id: MERCHANT, name: "Uji", sort_order: 0 }).returning("id").executeTakeFirstOrThrow();
    await db.insertInto("category_dishes").values([{ category_id: category.id, dish_id: kopi, sort_order: 0 }, { category_id: category.id, dish_id: air, sort_order: 1 }]).execute();
    await db.insertInto("stock_movements").values([{ store_id: STORE, dish_id: kopi, type: "stock_in", qty: "50" }, { store_id: STORE, dish_id: air, type: "stock_in", qty: "50" }]).execute();
    const beans = await db
      .insertInto("ingredients")
      .values({ merchant_id: MERCHANT, name: "Biji kopi", unit: "g", pack_qty_milli: 1_000_000, pack_cost: 250_000 })
      .returning("id")
      .executeTakeFirstOrThrow();
    await db.insertInto("recipe_lines").values({ merchant_id: MERCHANT, dish_id: kopi, ingredient_id: beans.id, qty_milli: 18_000 }).execute();
    // A POS, so a released order gets a job (never run here), and one kitchen printer for every dish.
    const integration = await db.insertInto("integrations").values({ merchant_id: MERCHANT, provider_code: "esb" }).returning("id").executeTakeFirstOrThrow();
    await db
      .insertInto("external_mappings")
      .values([
        { integration_id: integration.id, entity_type: "store", entity_id: STORE, external_code: "UJI-TEBET" },
        { integration_id: integration.id, entity_type: "dish", entity_id: kopi, external_code: "KUJ-01" },
        { integration_id: integration.id, entity_type: "dish", entity_id: air, external_code: "AUJ-01" },
      ])
      .execute();
    await db.insertInto("printers").values({ store_id: STORE, name: "Dapur", role: "kitchen", connection: "lan", address: "192.168.1.21:9100", paper_width_mm: 80 }).execute();
    // Takeaway is paid per order at the counter; dine in at a table goes on the table's bill.
    await db.updateTable("store_channels").set({ payment_timing: "pay_at_counter", is_enabled: true }).where("store_id", "=", STORE).where("channel", "=", "takeaway").execute();
    await db.updateTable("store_channels").set({ payment_timing: "open_bill", is_enabled: true }).where("store_id", "=", STORE).where("channel", "=", "dine_in").execute();

    const user = await db.insertInto("users").values({ email: "budi@uji.test", full_name: "Budi", password_hash: await hashPassword(PASSWORD) }).returning("id").executeTakeFirstOrThrow();
    membershipId = (await db.insertInto("memberships").values({ user_id: user.id, merchant_id: MERCHANT, role_id: OWNER_ROLE, status: "active" }).returning("id").executeTakeFirstOrThrow()).id;
    const registered = await registerCounterDevice(db, { merchantId: MERCHANT, storeId: STORE, code: "POS-01", name: "Kasir depan" }, NOON);
    deviceId = registered.deviceId;
    deviceToken = (await call("POST", "devices/pair", { pairingCode: registered.pairingCode })).deviceToken;
    session = (await call("POST", "auth/login", { email: "budi@uji.test", password: PASSWORD })).sessionToken;
    await call("POST", "shifts", { id: randomUUID(), openingCash: 100_000 });
  });

  afterAll(async () => {
    await db?.destroy();
  });

  it("holds a takeaway order paid at the counter: no kitchen ticket, stock, ingredients or POS job when it is sent", async () => {
    const id = await place(TAKEAWAY, kopi, 40_000);
    expect(await row(id)).toMatchObject({ status: "placed", payment_status: "pay_at_counter", kitchen_awaits_payment: true, kitchen_released_at: null });
    expect(await tickets(id)).toEqual([]);
    expect(await stock(id)).toEqual([]);
    expect(await ingredients(id)).toEqual([]);
    expect(await posJobs(id)).toEqual([]);
    // Nothing that runs on its own lets it through: a later ticket request, a POS push, the kitchen screen.
    await queueKitchenTicketsForOrder(db, STORE, id, NOON);
    expect(await tickets(id)).toEqual([]);
    expect(await call("POST", `orders/${id}/print-kitchen`, {})).toMatchObject({ jobs: [] });
    expect(await enqueueOrderPush(db, id)).toBeNull();
    expect(await posJobs(id)).toEqual([]);
    expect((await call("GET", "kitchen/items")).map((item: Loose) => item.orderId)).not.toContain(id);
    // Counter shows it waiting for its payment, and a slip is still fixed without a PIN however long it waits.
    const view = await call("GET", `orders/${id}`);
    expect(view).toMatchObject({ kitchenAwaitsPayment: true, outstanding: 40_000 });
    expect(view.items[0].pinFree).toEqual({ until: null });
  });

  it("refuses \"Cetak ulang dapur\" while the order waits for its payment, and reprints once it is paid (#523)", async () => {
    const id = await place(TAKEAWAY, kopi, 40_000);
    await expect(call("POST", `orders/${id}/print-kitchen`, { reprint: true })).rejects.toThrow(/HTTP 409: .*"code":"invalid_state".*"reason":"awaits_payment"/);
    expect(await tickets(id)).toEqual([]);
    expect(await db.selectFrom("order_items").select(["kitchen_printed_at", "kitchen_sent_at"]).where("order_id", "=", id).execute()).toEqual([{ kitchen_printed_at: null, kitchen_sent_at: null }]);
    // A part payment does not open it either.
    await pay(id, 15_000);
    await expect(call("POST", `orders/${id}/print-kitchen`, { reprint: true })).rejects.toThrow(/awaits_payment/);
    expect(await tickets(id)).toEqual([]);

    await pay(id, 25_000);
    expect(await tickets(id)).toHaveLength(1);
    const again = await call("POST", `orders/${id}/print-kitchen`, { reprint: true });
    expect(again.jobs).toHaveLength(1);
    expect(await tickets(id)).toHaveLength(2);
  });

  it("answers that a cancelled order is closed, not \"Terima bayar dulu\", on \"Cetak ulang dapur\" (#534)", async () => {
    for (const status of ["cancelled", "expired"] as const) {
      const id = await place(TAKEAWAY, kopi, 40_000);
      // Ended while it waited: the flag stays, but no payment can be taken any more.
      await db.updateTable("orders").set({ status }).where("id", "=", id).execute();
      expect(await row(id)).toMatchObject({ kitchen_awaits_payment: true });
      await expect(call("POST", `orders/${id}/print-kitchen`, { reprint: true })).rejects.toThrow(/HTTP 409: .*"code":"invalid_state".*"reason":"closed"/);
      expect(await tickets(id)).toEqual([]);
    }
  });

  it("releases nothing on a part payment, and everything once on the payment that settles it", async () => {
    const id = await place(TAKEAWAY, kopi, 40_000);
    await pay(id, 15_000);
    expect(await row(id)).toMatchObject({ payment_status: "pay_at_counter", kitchen_awaits_payment: true });
    expect(await tickets(id)).toEqual([]);
    expect(await stock(id)).toEqual([]);
    expect(await ingredients(id)).toEqual([]);
    expect(await posJobs(id)).toEqual([]);

    const paid = await pay(id, 25_000);
    expect(paid.order).toMatchObject({ kitchenAwaitsPayment: false, outstanding: 0 });
    const released = await row(id);
    expect(released).toMatchObject({ payment_status: "paid", kitchen_awaits_payment: false });
    // The items reached the kitchen when it was paid: the correction window runs from here (#301).
    expect(released.kitchen_released_at?.toISOString()).toBe(NOON.toISOString());
    expect(await tickets(id)).toHaveLength(1);
    expect(await stock(id)).toEqual([{ type: "sale", qty: "-2.000" }]);
    expect(await ingredients(id)).toEqual([{ type: "sale", qty_milli: "-36000" }]);
    expect(await posJobs(id)).toHaveLength(1);
    expect((await call("GET", "kitchen/items")).map((item: Loose) => item.orderId)).toContain(id);
  });

  it("releases once when the settle runs twice, also at the same moment", async () => {
    const id = await place(TAKEAWAY, kopi, 40_000);
    await pay(id, 40_000);
    await Promise.all([settle(till(), { kind: "order", id }), settle(till(), { kind: "order", id })]);
    await settle(till(), { kind: "order", id });
    expect(await tickets(id)).toHaveLength(1);
    expect(await stock(id)).toEqual([{ type: "sale", qty: "-2.000" }]);
    expect(await ingredients(id)).toHaveLength(1);
    expect(await posJobs(id)).toHaveLength(1);
    // A second payment on the paid order is refused, so it cannot release anything either.
    await expect(pay(id, 1_000)).rejects.toThrow(/sudah lunas/);
  });

  it("sends a table bill's order to the kitchen when it is sent, and to the POS only once the bill is paid in full (owner, 20 Okt)", async () => {
    const id = await place(TABLE, kopi, 40_000);
    expect(await row(id)).toMatchObject({ payment_status: "on_bill", kitchen_awaits_payment: false });
    expect(await tickets(id)).toHaveLength(1);
    expect(await stock(id)).toEqual([{ type: "sale", qty: "-2.000" }]);
    expect(await ingredients(id)).toHaveLength(1);
    // "Harus lunas baru kirim": nothing reaches ESB while the bill is open, nor after a part payment.
    expect(await posJobs(id)).toEqual([]);
    const tableSessionId = (await row(id)).table_session_id!;
    const payBill = (amount: number) => call("POST", "payments", { id: randomUUID(), tableSessionId, method: "cash_at_counter", amount, tendered: amount });
    await payBill(15_000);
    expect(await posJobs(id)).toEqual([]);
    await payBill(25_000);
    expect(await row(id)).toMatchObject({ payment_status: "paid" });
    expect(await posJobs(id)).toHaveLength(1);
  });

  describe("a table bill with nothing owed is paid in full (review 5589574096 of #536, QA S3)", () => {
    const TABLE_2 = { kind: "table", qrToken: "dev-table-2" } as const;
    const close = (tableSessionId: string) => call("POST", `table-sessions/${tableSessionId}/close`, {});
    const bill = (id: string) => db.selectFrom("table_sessions").select(["status", "grand_total"]).where("id", "=", id).executeTakeFirstOrThrow();

    it("sends each Rp0 round of a bill to the POS when it is sent, and lets the table close", async () => {
      const first = await place(TABLE_2, air, 0);
      const second = await place(TABLE_2, air, 0);
      const tableSessionId = (await row(first)).table_session_id!;
      expect((await row(second)).table_session_id).toBe(tableSessionId);
      expect(await row(first)).toMatchObject({ payment_status: "on_bill", grand_total: "0" });
      expect(await posJobs(first)).toHaveLength(1);
      expect(await posJobs(second)).toHaveLength(1);
      // Nothing to take: the till refuses a payment, and closing the table settles the bill instead.
      await expect(call("POST", "payments", { id: randomUUID(), tableSessionId, method: "cash_at_counter", amount: 1, tendered: 1 })).rejects.toThrow(/sudah lunas/);
      await close(tableSessionId);
      expect(await bill(tableSessionId)).toMatchObject({ status: "closed", grand_total: "0" });
      expect(await row(first)).toMatchObject({ payment_status: "paid" });
      expect(await row(second)).toMatchObject({ payment_status: "paid" });
      // Settling queues no second job for an order ESB already has.
      expect(await posJobs(first)).toHaveLength(1);
    });

    it("sends a bill comped to Rp0 by a discount on each order to the POS, and lets the table close", async () => {
      const id = await place(TABLE_2, kopi, 40_000);
      const tableSessionId = (await row(id)).table_session_id!;
      expect(await posJobs(id)).toEqual([]);
      expect(await call("POST", `orders/${id}/discounts`, { id: randomUUID(), percent: 100, reason: "Tamu langganan" })).toMatchObject({ grandTotal: 0 });
      expect(await posJobs(id)).toHaveLength(1);
      await close(tableSessionId);
      expect(await bill(tableSessionId)).toMatchObject({ status: "closed" });
      expect(await row(id)).toMatchObject({ payment_status: "paid" });
      expect(await posJobs(id)).toHaveLength(1);
    });

    /** Closing as a cashier whose role holds only these permissions, in a command's transaction. */
    const closeAs = (permissions: string[], tableSessionId: string) =>
      db.transaction().execute((trx) => closeTableSession({ ...till(), db: trx, actor: { ...till().actor, permissions: new Set(permissions) } }, { tableSessionId }));

    it("needs payment.take to close a bill that owes nothing, since closing it marks it paid (#556)", async () => {
      const id = await place(TABLE_2, air, 0);
      const tableSessionId = (await row(id)).table_session_id!;
      await expect(closeAs(["table.manage"], tableSessionId)).rejects.toMatchObject({ code: "forbidden", details: { permission: "payment.take" } });
      expect(await bill(tableSessionId)).toMatchObject({ status: "open" });
      expect(await row(id)).toMatchObject({ payment_status: "on_bill" });
      await closeAs(["table.manage", "payment.take"], tableSessionId);
      expect(await bill(tableSessionId)).toMatchObject({ status: "closed" });
      expect(await row(id)).toMatchObject({ payment_status: "paid" });
    });

    it("closes a paid bill, or an empty one, with table.manage alone (#556)", async () => {
      const id = await place(TABLE_2, kopi, 40_000);
      const paidBill = (await row(id)).table_session_id!;
      await call("POST", "payments", { id: randomUUID(), tableSessionId: paidBill, method: "cash_at_counter", amount: 40_000, tendered: 40_000 });
      await closeAs(["table.manage"], paidBill);
      expect(await bill(paidBill)).toMatchObject({ status: "closed" });

      const cancelled = await place(TABLE_2, kopi, 40_000);
      const emptyBill = (await row(cancelled)).table_session_id!;
      await db.updateTable("orders").set({ status: "cancelled" }).where("id", "=", cancelled).execute();
      await closeAs(["table.manage"], emptyBill);
      expect(await bill(emptyBill)).toMatchObject({ status: "cancelled" });
    });

    it("still refuses to close a bill that owes money", async () => {
      const id = await place(TABLE_2, kopi, 40_000);
      const tableSessionId = (await row(id)).table_session_id!;
      await expect(close(tableSessionId)).rejects.toThrow(/belum lunas/);
      expect(await posJobs(id)).toEqual([]);
      await call("POST", "payments", { id: randomUUID(), tableSessionId, method: "cash_at_counter", amount: 40_000, tendered: 40_000 });
      await close(tableSessionId);
      expect(await bill(tableSessionId)).toMatchObject({ status: "closed" });
    });
  });

  it("sends a cashier's own order to the POS only once Counter has it paid in full, not when it is placed or part paid (owner, 20 Okt)", async () => {
    const id = randomUUID();
    await call("POST", "orders", { id, channel: "takeaway", items: [{ id: randomUUID(), dishId: kopi, qty: 2 }], expectedGrandTotal: 40_000 });
    expect(await row(id)).toMatchObject({ status: "placed", payment_status: "pay_at_counter" });
    expect(await posJobs(id)).toEqual([]);
    await pay(id, 10_000);
    expect(await posJobs(id)).toEqual([]);
    await pay(id, 30_000);
    expect(await row(id)).toMatchObject({ payment_status: "paid" });
    expect(await posJobs(id)).toHaveLength(1);
  });

  it("sends a cashier's own order comped to Rp0 to the POS, since no payment will settle it", async () => {
    const id = randomUUID();
    await call("POST", "orders", { id, channel: "takeaway", items: [{ id: randomUUID(), dishId: kopi, qty: 2 }], expectedGrandTotal: 40_000 });
    expect(await posJobs(id)).toEqual([]);
    expect(await call("POST", `orders/${id}/discounts`, { id: randomUUID(), percent: 100, reason: "Tamu langganan" })).toMatchObject({ grandTotal: 0 });
    expect(await posJobs(id)).toHaveLength(1);
  });

  it("never lets a job queued for an unpaid order reach the POS: the push is held until it is paid (owner, 20 Okt)", async () => {
    const id = await place(TAKEAWAY, kopi, 40_000);
    // A job left from before the rule, as if queued for an order still owed at the counter.
    await db.updateTable("orders").set({ kitchen_awaits_payment: false }).where("id", "=", id).execute();
    expect(pushBlocker(await row(id))).toMatch(/payment pay_at_counter before push/);
    expect(pushBlocker({ ...(await row(id)), payment_status: "on_bill" })).toMatch(/payment on_bill before push/);
    expect(pushBlocker({ ...(await row(id)), payment_status: "paid" })).toBeNull();
    // Nothing to pay is paid in full.
    expect(pushBlocker({ ...(await row(id)), grand_total: "0" })).toBeNull();
    expect(await enqueueOrderPush(db, id)).toBeNull();
  });

  it("sends a test order to the kitchen when it is sent, with no stock and no POS (ADR-058)", async () => {
    const token = (await createTestPass(db, { merchantId: MERCHANT, storeId: STORE, membershipId: null }, NOON)).token;
    const id = await place(TAKEAWAY, kopi, 40_000, { testToken: token });
    expect(await row(id)).toMatchObject({ is_test: true, payment_status: "pay_at_counter", kitchen_awaits_payment: false });
    expect(await tickets(id)).toHaveLength(1);
    expect(await stock(id)).toEqual([]);
    expect(await posJobs(id)).toEqual([]);
  });

  it("sends an Rp0 order to the kitchen when it is sent: there is nothing to pay", async () => {
    const id = await place(TAKEAWAY, air, 0);
    expect(await row(id)).toMatchObject({ payment_status: "pay_at_counter", kitchen_awaits_payment: false });
    expect(await tickets(id)).toHaveLength(1);
    expect(await stock(id)).toEqual([{ type: "sale", qty: "-2.000" }]);
    expect(await posJobs(id)).toHaveLength(1);
    // One answer for every screen (#534): the guest's page, Counter's list and its order sheet.
    expect((await getGuestOrder(db, MERCHANT, id))?.nothingDue).toBe(true);
    expect((await call("GET", `orders/${id}`)).nothingDue).toBe(true);
    expect((await call("GET", "orders?scope=open")).find((o: Loose) => o.id === id)?.nothingDue).toBe(true);
  });

  it("warns before payment when the stock ran out while it waited, and still takes the payment (PM option A)", async () => {
    const id = await place(TAKEAWAY, kopi, 40_000);
    expect((await call("GET", `orders/${id}`)).stockShort).toEqual([]);
    // Other sales took the rest while this one waited: one coffee left for two.
    const onHand = Number((await db.selectFrom("store_stock").select("qty_on_hand").where("store_id", "=", STORE).where("dish_id", "=", kopi).executeTakeFirstOrThrow()).qty_on_hand);
    await db.insertInto("stock_movements").values({ store_id: STORE, dish_id: kopi, type: "adjustment", qty: String(1 - onHand), reason: "Uji" }).execute();
    expect((await call("GET", `orders/${id}`)).stockShort).toEqual(["Kopi Uji"]);
    const paid = await pay(id, 40_000);
    expect(paid.order).toMatchObject({ outstanding: 0, kitchenAwaitsPayment: false, stockShort: [] });
    expect(await stock(id)).toEqual([{ type: "sale", qty: "-2.000" }]);
    expect(await tickets(id)).toHaveLength(1);
    await db.insertInto("stock_movements").values({ store_id: STORE, dish_id: kopi, type: "stock_in", qty: "50" }).execute();
  });

  it("releases an order a comp of the whole order leaves at Rp0, since no payment can settle it (review of #454)", async () => {
    const id = await place(TAKEAWAY, kopi, 40_000);
    expect((await getGuestOrder(db, MERCHANT, id))?.nothingDue).toBe(false);
    expect((await call("GET", `orders/${id}`)).nothingDue).toBe(false);
    const view = await call("POST", `orders/${id}/discounts`, { id: randomUUID(), percent: 100, reason: "Tamu langganan" });
    expect(view).toMatchObject({ grandTotal: 0, outstanding: 0, kitchenAwaitsPayment: false, nothingDue: true });
    // The guest's page reads the same answer on its next poll, without a reload (#534).
    expect((await getGuestOrder(db, MERCHANT, id))?.nothingDue).toBe(true);
    expect(await row(id)).toMatchObject({ payment_status: "pay_at_counter", kitchen_awaits_payment: false });
    expect((await row(id)).kitchen_released_at?.toISOString()).toBe(NOON.toISOString());
    expect(await tickets(id)).toHaveLength(1);
    expect(await stock(id)).toEqual([{ type: "sale", qty: "-2.000" }]);
    expect(await ingredients(id)).toHaveLength(1);
    expect(await posJobs(id)).toHaveLength(1);
    await expect(pay(id, 1_000)).rejects.toThrow(/sudah lunas/);
  });

  it("settles and releases an order whose part payment covers what a void left (review of #454)", async () => {
    const id = await place(TAKEAWAY, kopi, 40_000);
    await pay(id, 20_000);
    expect(await tickets(id)).toEqual([]);
    const item = (await call("GET", `orders/${id}`)).items[0];
    const voided = await call("POST", `orders/${id}/void`, { lines: [{ itemId: item.id, qty: 1 }], reason: "Tamu batal satu" });
    expect(voided.order).toMatchObject({ grandTotal: 20_000, outstanding: 0, kitchenAwaitsPayment: false });
    expect(await row(id)).toMatchObject({ payment_status: "paid", kitchen_awaits_payment: false });
    expect(await tickets(id)).toHaveLength(1);
    expect(await stock(id)).toEqual([{ type: "sale", qty: "-1.000" }]);
    expect(await ingredients(id)).toEqual([{ type: "sale", qty_milli: "-18000" }]);
    expect(await posJobs(id)).toHaveLength(1);
  });

  it("takes stock at the payment from what the order still has, after a void while it waited", async () => {
    const id = await place(TAKEAWAY, kopi, 40_000);
    const item = (await call("GET", `orders/${id}`)).items[0];
    // One of the two coffees taken off before payment: nothing was taken, so nothing comes back.
    await call("POST", `orders/${id}/void`, { lines: [{ itemId: item.id, qty: 1 }], reason: "Salah pesan" });
    expect(await stock(id)).toEqual([]);
    await pay(id, 20_000);
    expect(await stock(id)).toEqual([{ type: "sale", qty: "-1.000" }]);
    expect(await ingredients(id)).toEqual([{ type: "sale", qty_milli: "-18000" }]);
    expect(await tickets(id)).toHaveLength(1);
  });
});
