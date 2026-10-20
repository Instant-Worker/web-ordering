import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { Kysely, PostgresDialect, sql } from "kysely";
import { Client, Pool } from "pg";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { migrate } from "@/server/db/migrations";
import type { DB } from "@/server/db/types";

vi.mock("server-only", () => ({}));

const { GuestOrderError, parseGuestOrderInput, placeGuestOrder, quoteGuestOrder } = await import("@/server/order/place");
const { TEST_ORDER_CHILD_TABLES, TEST_ORDER_MONEY_TABLES, countTestOrders, createTestPass, deleteMerchantTestOrders, deleteTestOrder, sweepExpiredTestOrders, realOrder } =
  await import("@/server/order/test-orders");
const { applyDiscount, cancelOrder, deleteTestOrderAtCounter, recomputeTableSession, voidItems } = await import("@/server/counter/orders");
const { requestApproval } = await import("@/server/counter/approvals");
const { CounterError } = await import("@/server/counter/errors");
const { salesReport } = await import("@/server/reports/sales");
const { buildOrderSnapshot } = await import("@/server/crm-bridge/index");
const { enqueueOrderPush, pushBlocker } = await import("@/server/pos/jobs");
const { takeOrderStock } = await import("@/server/payments/settlement");
const { takeOrderIngredients } = await import("@/server/costing/deduction");
const { createMerchantAccount } = await import("@/server/onboarding/service");
const { balance, settle } = await import("@/server/counter/payments");
const { closeTableSession, listTables } = await import("@/server/counter/tables");
type CounterContext = import("@/server/counter/context").CounterContext;

/*
 * Test orders (#159, ADR-058) against PostgreSQL: a test order and a real order placed side by side on
 * Nostro's dev seed, then every consumer that counts money, stock or customers is asked about both.
 * Each check fails if that consumer stops leaving test orders out.
 */
const testDatabaseUrl = process.env.TEST_DATABASE_URL;

const MERCHANT = "4e0d0000-0000-4000-8000-000000000001";
const STORE = "4e0d0000-0000-4000-8000-000000000101";
const NOON = new Date("2026-09-26T12:00:00+07:00");
const DAY = "2026-09-26";
const TAKEAWAY = { kind: "store", storeCode: "TBT", channel: "takeaway" } as const;

describe.skipIf(!testDatabaseUrl)("test orders against PostgreSQL (ADR-058)", () => {
  let db: Kysely<DB>;
  let dishId: string;
  let otherMerchant: string;
  let otherStore: string;
  let token: string;
  let testOrderId: string;
  let realOrderId: string;

  const order = (key = randomUUID()) =>
    parseGuestOrderInput({ idempotencyKey: key, channel: "takeaway", items: [{ dishId, qty: 2, note: null, options: [] }], customerName: "Rina", customerPhone: "+6281234567890", expectedGrandTotal: 40000 });

  const errorOf = async (promise: Promise<unknown>) => {
    try {
      await promise;
    } catch (error) {
      if (error instanceof GuestOrderError) return error;
      throw error;
    }
    throw new Error("expected a GuestOrderError");
  };

  beforeAll(async () => {
    const client = new Client({ connectionString: testDatabaseUrl });
    await client.connect();
    await client.query("DROP SCHEMA public CASCADE; CREATE SCHEMA public;");
    await migrate(client, path.join(process.cwd(), "db/migrations"));
    await client.query(await readFile(path.join(process.cwd(), "db/seeds/dev_nostro.sql"), "utf8"));
    // The till takes cash, so orders paid at the counter can be placed (review 5566249844 of #201).
    await client.query("INSERT INTO merchant_payment_methods (merchant_id, payment_method_code) SELECT id, 'cash_at_counter' FROM merchants ON CONFLICT DO NOTHING");
    await client.end();
    db = new Kysely<DB>({ dialect: new PostgresDialect({ pool: new Pool({ connectionString: testDatabaseUrl }) }) });

    // One tracked dish with stock and a recipe, a POS integration, and takeaway paid at the counter, so a
    // real order takes stock and ingredients, goes to the POS and to CRM (once paid at the counter, #442).
    dishId = (
      await db.insertInto("dishes").values({ merchant_id: MERCHANT, name: "Kopi Uji", base_price: 20000, track_stock: true }).returning("id").executeTakeFirstOrThrow()
    ).id;
    const category = await db.insertInto("categories").values({ merchant_id: MERCHANT, name: "Uji", sort_order: 0 }).returning("id").executeTakeFirstOrThrow();
    await db.insertInto("category_dishes").values({ category_id: category.id, dish_id: dishId, sort_order: 0 }).execute();
    await db.insertInto("stock_movements").values({ store_id: STORE, dish_id: dishId, type: "stock_in", qty: "10" }).execute();
    const ingredient = await db
      .insertInto("ingredients")
      .values({ merchant_id: MERCHANT, name: "Biji kopi", unit: "g", pack_qty_milli: 1_000_000, pack_cost: 250_000 })
      .returning("id")
      .executeTakeFirstOrThrow();
    await db.insertInto("recipe_lines").values({ merchant_id: MERCHANT, dish_id: dishId, ingredient_id: ingredient.id, qty_milli: 18_000 }).execute();
    const integration = await db.insertInto("integrations").values({ merchant_id: MERCHANT, provider_code: "esb" }).returning("id").executeTakeFirstOrThrow();
    await db
      .insertInto("external_mappings")
      .values([
        { integration_id: integration.id, entity_type: "store", entity_id: STORE, external_code: "NOSTRO-TEBET" },
        { integration_id: integration.id, entity_type: "dish", entity_id: dishId, external_code: "KUJ-01" },
      ])
      .execute();
    await db.updateTable("store_channels").set({ payment_timing: "pay_at_counter" }).where("store_id", "=", STORE).where("channel", "=", "takeaway").execute();

    const other = await createMerchantAccount(db, { businessName: "Warung Lain", fullName: "Lain", email: "lain@warung.test", password: "password-lain-1" });
    if (!other.ok) throw new Error("sign-up failed");
    otherMerchant = other.merchantId;
    otherStore = (await db.selectFrom("stores").select("id").where("merchant_id", "=", otherMerchant).executeTakeFirstOrThrow()).id;

    token = (await createTestPass(db, { merchantId: MERCHANT, storeId: STORE, membershipId: null }, NOON)).token;
    testOrderId = (await placeGuestOrder(db, "nostro-cafe", TAKEAWAY, order(), NOON, { testToken: token })).order.id;
    realOrderId = (await placeGuestOrder(db, "nostro-cafe", TAKEAWAY, order(), NOON)).order.id;
    // The real one is paid at the counter, which sends it to the kitchen, stock and the POS (#442); the test order went at once.
    await settle(
      { db, device: { id: null, storeId: STORE, merchantId: MERCHANT }, actor: { membershipId: null, permissions: new Set() }, now: NOON, at: NOON, offline: false } as unknown as CounterContext,
      { kind: "order", id: realOrderId },
    );
  });

  afterAll(async () => {
    await db?.destroy();
  });

  it("saves the test order marked, at the counter, without a phone, expiring after 24 hours", async () => {
    const row = await db.selectFrom("orders").select(["is_test", "test_expires_at", "status", "payment_status", "customer_phone"]).where("id", "=", testOrderId).executeTakeFirstOrThrow();
    expect(row).toMatchObject({ is_test: true, status: "placed", payment_status: "pay_at_counter", customer_phone: null });
    expect(new Date(row.test_expires_at!).getTime()).toBe(NOON.getTime() + 24 * 3600_000);
    expect((await db.selectFrom("orders").select("is_test").where("id", "=", realOrderId).executeTakeFirstOrThrow()).is_test).toBe(false);
  });

  it("takes no dish stock and no ingredients, here or when settled later", async () => {
    const moves = (orderId: string) =>
      db.selectFrom("stock_movements as m").innerJoin("order_items as oi", "oi.id", "m.order_item_id").select("m.qty").where("oi.order_id", "=", orderId).execute();
    const ingredients = (orderId: string) => db.selectFrom("ingredient_movements").select("id").where("order_id", "=", orderId).execute();
    expect(await moves(realOrderId)).toHaveLength(1);
    expect(await ingredients(realOrderId)).toHaveLength(1);
    await takeOrderStock(db, testOrderId);
    await takeOrderIngredients(db, MERCHANT, testOrderId);
    expect(await moves(testOrderId)).toHaveLength(0);
    expect(await ingredients(testOrderId)).toHaveLength(0);
  });

  it("never reaches the POS", async () => {
    const jobs = (orderId: string) => db.selectFrom("integration_jobs").select("id").where("entity_type", "=", "order").where("entity_id", "=", orderId).execute();
    expect(await jobs(realOrderId)).toHaveLength(1);
    expect(await enqueueOrderPush(db, testOrderId)).toBeNull();
    expect(await jobs(testOrderId)).toHaveLength(0);
    expect(pushBlocker({ status: "placed", payment_status: "pay_at_counter", is_test: true })).toMatch(/test order/);
  });

  it("is not told to CRM, so it earns no points and makes no member", async () => {
    const outbox = (orderId: string) => db.selectFrom("event_outbox").select("id").where(sql<boolean>`payload->>'order_id' = ${orderId}`).execute();
    expect((await outbox(realOrderId)).length).toBeGreaterThan(0);
    expect(await outbox(testOrderId)).toHaveLength(0);
    // A status change later stays out too.
    await db.updateTable("orders").set({ status: "completed" }).where("id", "=", testOrderId).execute();
    expect(await outbox(testOrderId)).toHaveLength(0);
    expect(await buildOrderSnapshot(db, testOrderId)).toBeNull();
    expect(await buildOrderSnapshot(db, realOrderId)).not.toBeNull();
  });

  it("is in no report and not in the day close", async () => {
    const scope = { merchantId: MERCHANT, storeIds: null };
    // Both paid at the counter, so only the test marker can keep one out of the sales (#372 counts paid orders).
    await db.updateTable("orders").set({ payment_status: "paid" }).where("id", "in", [realOrderId, testOrderId]).execute();
    const report = await salesReport(db, scope, { storeId: null, from: DAY, to: DAY, channel: null });
    expect(report.summary.orders).toBe(1);
    expect(report.summary.gross).toBe(40000);
    const counted = await db.selectFrom("orders as o").select("o.id").where("o.merchant_id", "=", MERCHANT).where(realOrder("o")).execute();
    expect(counted.map((o) => o.id)).toEqual([realOrderId]);

    const closing = await sql<{ id: string }>`SELECT close_business_day(${STORE}::uuid, ${DAY}::date, NULL, 'system') AS id`.execute(db);
    const day = await db.selectFrom("daily_closings").select(["order_count", "gross_sales"]).where("id", "=", closing.rows[0].id).executeTakeFirstOrThrow();
    expect(day).toMatchObject({ order_count: 1 });
    expect(Number(day.gross_sales)).toBe(40000);
    // Back to how they were placed, for the tests below.
    await db.updateTable("orders").set({ payment_status: "pay_at_counter" }).where("id", "in", [realOrderId, testOrderId]).execute();
  });

  it("takes no payment and cannot be turned into a real order, nor a real order into a test", async () => {
    const method = await db.selectFrom("merchant_payment_methods").select("id").where("merchant_id", "=", MERCHANT).executeTakeFirstOrThrow();
    await expect(
      db.insertInto("payments").values({ order_id: testOrderId, merchant_payment_method_id: method.id, amount: 40000, status: "paid", idempotency_key: randomUUID() }).execute(),
    ).rejects.toThrow(/test order/);
    await expect(db.updateTable("orders").set({ is_test: false }).where("id", "=", testOrderId).execute()).rejects.toThrow(/is_test/);
    await expect(db.updateTable("orders").set({ is_test: true, test_expires_at: NOON }).where("id", "=", realOrderId).execute()).rejects.toThrow(/is_test/);
  });

  it("refuses an expired pass, another merchant's pass and another store's pass, and saves nothing", async () => {
    const before = await db.selectFrom("orders").select((eb) => eb.fn.countAll<string>().as("n")).executeTakeFirstOrThrow();
    const later = new Date(NOON.getTime() + 25 * 3600_000);
    expect((await errorOf(placeGuestOrder(db, "nostro-cafe", TAKEAWAY, order(), later, { testToken: token }))).code).toBe("test_expired");
    const foreign = (await createTestPass(db, { merchantId: otherMerchant, storeId: otherStore, membershipId: null }, NOON)).token;
    expect((await errorOf(placeGuestOrder(db, "nostro-cafe", TAKEAWAY, order(), NOON, { testToken: foreign }))).code).toBe("test_expired");
    await expect(createTestPass(db, { merchantId: otherMerchant, storeId: STORE, membershipId: null }, NOON)).rejects.toThrow(/store not found/);
    const after = await db.selectFrom("orders").select((eb) => eb.fn.countAll<string>().as("n")).executeTakeFirstOrThrow();
    expect(after.n).toBe(before.n);
  });

  it("places a test order while the store is paused, which a real order cannot", async () => {
    await db
      .insertInto("store_settings")
      .values({ store_id: STORE, is_paused: true })
      .onConflict((oc) => oc.column("store_id").doUpdateSet({ is_paused: true }))
      .execute();
    const cart = { channel: "takeaway" as const, items: [{ dishId, qty: 1, note: null, options: [] }] };
    expect((await errorOf(quoteGuestOrder(db, "nostro-cafe", TAKEAWAY, cart, NOON))).code).toBe("paused");
    const quote = await quoteGuestOrder(db, "nostro-cafe", TAKEAWAY, cart, NOON, null, token);
    expect(quote.grandTotal).toBe(20000);
    await db.updateTable("store_settings").set({ is_paused: false }).where("store_id", "=", STORE).execute();
  });

  it("deletes only test orders, only the merchant's own, and sweeps them when their time is up", async () => {
    expect(await deleteTestOrder(db, MERCHANT, realOrderId, null)).toBe(false);
    expect(await deleteTestOrder(db, otherMerchant, testOrderId, null)).toBe(false);
    expect(await deleteTestOrder(db, MERCHANT, testOrderId, [otherStore])).toBe(false);
    const printer = await db.insertInto("printers").values({ store_id: STORE, name: "DAPUR UJI", role: "kitchen", connection: "lan", address: "192.168.1.61" }).returning("id").executeTakeFirstOrThrow();
    await db.insertInto("print_jobs").values({ store_id: STORE, printer_id: printer.id, order_id: testOrderId, type: "kitchen_ticket" }).execute();
    expect(await deleteTestOrder(db, MERCHANT, testOrderId, [STORE])).toBe(true);
    expect(await db.selectFrom("orders").select("id").where("id", "=", testOrderId).executeTakeFirst()).toBeUndefined();
    expect(await db.selectFrom("print_jobs").select("id").where("order_id", "=", testOrderId).executeTakeFirst()).toBeUndefined();

    const second = (await placeGuestOrder(db, "nostro-cafe", TAKEAWAY, order(), NOON, { testToken: token })).order.id;
    expect(await sweepExpiredTestOrders(db, new Date(NOON.getTime() + 23 * 3600_000))).toEqual({ deleted: 0 });
    expect(await sweepExpiredTestOrders(db, new Date(NOON.getTime() + 25 * 3600_000))).toEqual({ deleted: 1 });
    expect(await db.selectFrom("orders").select("id").where("id", "=", second).executeTakeFirst()).toBeUndefined();
    expect(await db.selectFrom("test_order_passes").select("id").where("merchant_id", "=", MERCHANT).execute()).toHaveLength(0);
    // The real order is untouched throughout.
    expect(await db.selectFrom("orders").select("id").where("id", "=", realOrderId).executeTakeFirst()).toBeDefined();
    expect(await deleteMerchantTestOrders(db, MERCHANT, null)).toBe(0);
  });

  it("deletes a test order that has a void, a manager approval and a PIN attempt, and the clean one next to it (review of #218)", async () => {
    const role = (await db.selectFrom("roles").select("id").where("merchant_id", "=", MERCHANT).executeTakeFirstOrThrow()).id;
    const user = await db.insertInto("users").values({ email: "manajer@uji.test", full_name: "Manajer Uji" }).returning("id").executeTakeFirstOrThrow();
    const manager = (await db.insertInto("memberships").values({ user_id: user.id, merchant_id: MERCHANT, role_id: role }).returning("id").executeTakeFirstOrThrow()).id;
    const device = (
      await db.insertInto("ordering_devices").values({ store_id: STORE, type: "console", code: "UJI-1", name: "Kasir uji" }).returning("id").executeTakeFirstOrThrow()
    ).id;
    // The sweep above removed the pass; a new one for these two orders.
    const pass = (await createTestPass(db, { merchantId: MERCHANT, storeId: STORE, membershipId: manager }, NOON)).token;
    const poisoned = (await placeGuestOrder(db, "nostro-cafe", TAKEAWAY, order(), NOON, { testToken: pass })).order.id;
    const clean = (await placeGuestOrder(db, "nostro-cafe", TAKEAWAY, order(), NOON, { testToken: pass })).order.id;
    const item = (await db.selectFrom("order_items").select("id").where("order_id", "=", poisoned).executeTakeFirstOrThrow()).id;
    const approval = await db
      .insertInto("manager_approvals")
      .values({
        merchant_id: MERCHANT,
        store_id: STORE,
        device_id: device,
        action: "void",
        order_id: poisoned,
        payload: JSON.stringify({ lines: [{ itemId: item, qty: 1 }] }),
        reason: "Salah input",
        requested_by: manager,
        approved_by: manager,
        created_at: NOON,
        expires_at: new Date(NOON.getTime() + 300_000),
      })
      .returning("id")
      .executeTakeFirstOrThrow();
    await db
      .insertInto("order_item_voids")
      .values({ merchant_id: MERCHANT, store_id: STORE, order_id: poisoned, order_item_id: item, qty: 1, reason: "Salah input", wasted: true, approval_id: approval.id, voided_by: manager })
      .execute();
    await db
      .insertInto("manager_pin_attempts")
      .values({ merchant_id: MERCHANT, store_id: STORE, device_id: device, manager_id: manager, requested_by: manager, action: "void", order_id: poisoned, outcome: "wrong_pin" })
      .execute();

    // Both are due; one tick deletes both, so one order cannot hold back the rest.
    expect(await sweepExpiredTestOrders(db, new Date(NOON.getTime() + 25 * 3600_000))).toEqual({ deleted: 2 });
    for (const id of [poisoned, clean]) expect(await db.selectFrom("orders").select("id").where("id", "=", id).executeTakeFirst()).toBeUndefined();
    for (const table of ["order_item_voids", "manager_approvals", "manager_pin_attempts"] as const) {
      expect(await db.selectFrom(table).select("order_id").where("order_id", "=", poisoned).executeTakeFirst()).toBeUndefined();
    }
    expect(await db.selectFrom("orders").select("id").where("id", "=", realOrderId).executeTakeFirst()).toBeDefined();
  });
  it("refuses a void, a cancel, a discount and a manager approval on a test order at the Counter API, then deletes it", async () => {
    const pass = (await createTestPass(db, { merchantId: MERCHANT, storeId: STORE, membershipId: null }, NOON)).token;
    const id = (await placeGuestOrder(db, "nostro-cafe", TAKEAWAY, order(), NOON, { testToken: pass })).order.id;
    const item = (await db.selectFrom("order_items").select("id").where("order_id", "=", id).executeTakeFirstOrThrow()).id;
    const member = await db.selectFrom("memberships").select(["id", "user_id"]).where("merchant_id", "=", MERCHANT).executeTakeFirstOrThrow();
    const device = await db.selectFrom("ordering_devices").select(["id", "code", "name"]).where("store_id", "=", STORE).executeTakeFirstOrThrow();
    const ctx = {
      db,
      device: { id: device.id, code: device.code, name: device.name, storeId: STORE, storeCode: "TBT", storeName: "Tebet", timezone: "Asia/Jakarta", merchantId: MERCHANT, merchantSlug: "nostro-cafe", merchantName: "Nostro" },
      actor: { sessionId: null, membershipId: member.id, userId: member.user_id, fullName: "Kasir", email: "kasir@uji.test", roleName: "Owner", permissions: new Set(["order.create", "order.void", "order.cancel", "order.discount"]) },
      now: NOON,
      at: NOON,
      offline: false,
      orderBaseUrl: null,
    };
    const refused = async (promise: Promise<unknown>) => {
      const error = await promise.then(
        () => null,
        (e: unknown) => e,
      );
      expect(error).toBeInstanceOf(CounterError);
      expect(error).toMatchObject({ code: "invalid_state", details: { reason: "test_order" } });
    };
    await refused(voidItems(ctx, { orderId: id, itemIds: [item], reason: "Salah input" }));
    await refused(cancelOrder(ctx, { orderId: id, reason: "Batal" }));
    await refused(applyDiscount(ctx, { orderId: id, id: randomUUID(), amount: 1000, reason: "Langganan" }));
    await refused(requestApproval(db, ctx.device, ctx.actor, { managerId: member.id, pin: "000000", orderId: id, reason: "Salah input", request: { action: "void", lines: [{ itemId: item, qty: 1 }] } }, NOON));
    for (const table of ["order_item_voids", "order_discounts", "manager_approvals", "manager_pin_attempts"] as const) {
      expect(await db.selectFrom(table).select("order_id").where("order_id", "=", id).executeTakeFirst()).toBeUndefined();
    }
    expect(await deleteTestOrderAtCounter(ctx, { orderId: id })).toEqual({ orderId: id, deleted: true });
    expect(await db.selectFrom("orders").select("id").where("id", "=", id).executeTakeFirst()).toBeUndefined();
  });

  it("counts test orders in the same stores the delete reaches (review of #218)", async () => {
    const pass = (await createTestPass(db, { merchantId: MERCHANT, storeId: STORE, membershipId: null }, NOON)).token;
    const id = (await placeGuestOrder(db, "nostro-cafe", TAKEAWAY, order(), NOON, { testToken: pass })).order.id;
    expect(await countTestOrders(db, MERCHANT)).toBe(1);
    expect(await countTestOrders(db, MERCHANT, [STORE])).toBe(1);
    // A manager of another store sees none and deletes none.
    const elsewhere = (await db.selectFrom("stores").select("id").where("merchant_id", "=", MERCHANT).where("id", "!=", STORE).executeTakeFirst())?.id ?? randomUUID();
    expect(await countTestOrders(db, MERCHANT, [elsewhere])).toBe(0);
    expect(await deleteMerchantTestOrders(db, MERCHANT, [elsewhere])).toBe(0);
    expect(await countTestOrders(db, MERCHANT, [])).toBe(0);
    expect(await countTestOrders(db, otherMerchant)).toBe(0);
    expect(await deleteMerchantTestOrders(db, MERCHANT, [STORE])).toBe(1);
    expect(await db.selectFrom("orders").select("id").where("id", "=", id).executeTakeFirst()).toBeUndefined();
    expect(await countTestOrders(db, MERCHANT)).toBe(0);
  });

  it("leaves a test order out of a table bill's total, and lowers the total when the test order is deleted at Counter or swept (#521)", async () => {
    const table = await db.selectFrom("dining_tables").select("id").where("store_id", "=", STORE).where("qr_token", "=", "dev-table-1").executeTakeFirstOrThrow();
    const bill = (await db.insertInto("table_sessions").values({ store_id: STORE, table_id: table.id, opened_via: "qr" }).returning("id").executeTakeFirstOrThrow()).id;
    let n = 0;
    const onBill = (total: number, test: boolean) =>
      db
        .insertInto("orders")
        .values({
          merchant_id: MERCHANT, store_id: STORE, source: "qr_table", channel: "dine_in", business_date: DAY, order_no: `B${String(++n).padStart(3, "0")}`,
          subtotal: total, grand_total: total, rounding_mode: "none", status: "placed", payment_status: "on_bill", table_session_id: bill,
          ...(test ? { is_test: true, test_expires_at: new Date(NOON.getTime() + 24 * 3600_000) } : {}),
        })
        .returning("id")
        .executeTakeFirstOrThrow();
    const total = async () => Number((await db.selectFrom("table_sessions").select("grand_total").where("id", "=", bill).executeTakeFirstOrThrow()).grand_total);
    // What the bill read before #521, with the test order counted in.
    const stale = (amount: number) => db.updateTable("table_sessions").set({ subtotal: amount, grand_total: amount }).where("id", "=", bill).execute();

    await onBill(30_000, false);
    const atCounter = (await onBill(12_000, true)).id;
    await recomputeTableSession(db, bill);
    expect(await total()).toBe(30_000);

    const member = await db.selectFrom("memberships").select(["id", "user_id"]).where("merchant_id", "=", MERCHANT).executeTakeFirstOrThrow();
    const device = await db.selectFrom("ordering_devices").select(["id", "code", "name"]).where("store_id", "=", STORE).executeTakeFirstOrThrow();
    const ctx = {
      db,
      device: { id: device.id, code: device.code, name: device.name, storeId: STORE, storeCode: "TBT", storeName: "Tebet", timezone: "Asia/Jakarta", merchantId: MERCHANT, merchantSlug: "nostro-cafe", merchantName: "Nostro" },
      actor: { sessionId: null, membershipId: member.id, userId: member.user_id, fullName: "Kasir", email: "kasir@uji.test", roleName: "Owner", permissions: new Set(["order.create", "order.cancel", "payment.take"]) },
      now: NOON,
      at: NOON,
      offline: false,
      orderBaseUrl: null,
    } as unknown as CounterContext;

    await stale(42_000);
    expect(await deleteTestOrderAtCounter(ctx, { orderId: atCounter })).toEqual({ orderId: atCounter, deleted: true });
    expect(await total()).toBe(30_000);

    await onBill(9_000, true);
    await stale(39_000);
    const swept = await sweepExpiredTestOrders(db, new Date(NOON.getTime() + 25 * 3600_000));
    expect(swept.deleted).toBeGreaterThanOrEqual(1);
    expect(await total()).toBe(30_000);

    // With the test orders gone, the bill takes payment for the real order's total.
    expect(await balance(ctx, { kind: "session", id: bill })).toMatchObject({ grandTotal: 30_000, paid: 0 });
  });

  it("lets Counter close a bill whose only live order is a test order, and does not count it on the table (review 5588463811 of #528)", async () => {
    const table = await db.selectFrom("dining_tables").select("id").where("store_id", "=", STORE).where("qr_token", "=", "dev-table-2").executeTakeFirstOrThrow();
    const bill = (await db.insertInto("table_sessions").values({ store_id: STORE, table_id: table.id, opened_via: "qr" }).returning("id").executeTakeFirstOrThrow()).id;
    await db
      .insertInto("orders")
      .values({
        merchant_id: MERCHANT, store_id: STORE, source: "qr_table", channel: "dine_in", business_date: DAY, order_no: "C001",
        subtotal: 15_000, grand_total: 15_000, rounding_mode: "none", status: "placed", payment_status: "on_bill", table_session_id: bill,
        is_test: true, test_expires_at: new Date(NOON.getTime() + 24 * 3600_000),
      })
      .execute();
    const member = await db.selectFrom("memberships").select(["id", "user_id"]).where("merchant_id", "=", MERCHANT).executeTakeFirstOrThrow();
    const device = await db.selectFrom("ordering_devices").select(["id", "code", "name"]).where("store_id", "=", STORE).executeTakeFirstOrThrow();
    const ctx = {
      db,
      device: { id: device.id, code: device.code, name: device.name, storeId: STORE, storeCode: "TBT", storeName: "Tebet", timezone: "Asia/Jakarta", merchantId: MERCHANT, merchantSlug: "nostro-cafe", merchantName: "Nostro" },
      actor: { sessionId: null, membershipId: member.id, userId: member.user_id, fullName: "Kasir", email: "kasir@uji.test", roleName: "Owner", permissions: new Set(["table.manage"]) },
      now: NOON,
      at: NOON,
      offline: false,
      orderBaseUrl: null,
    } as unknown as CounterContext;

    const onTable = (await listTables({ db, device: ctx.device, now: NOON })).find((t) => t.session?.id === bill);
    expect(onTable?.session?.orderCount).toBe(0);

    await closeTableSession(ctx, { tableSessionId: bill });
    expect((await db.selectFrom("table_sessions").select("status").where("id", "=", bill).executeTakeFirstOrThrow()).status).toBe("cancelled");
  });

  it("knows every table that points at a test order's rows without a cascade, at any depth, so a new one cannot break the sweep", async () => {
    // Every table whose rows go when a test order goes: the order, the tables the delete clears, and
    // everything that cascades from them, followed down to any depth (review 5564027417 of #218: a table
    // under order_charges fails the delete just like one under orders). A foreign key into any of them
    // that neither cascades nor sets null fails the delete unless the delete clears it first, or it is a
    // money table, which a test order never has rows in.
    const roots = ["orders", ...TEST_ORDER_CHILD_TABLES];
    const blocking = async (executor: Kysely<DB>) =>
      (
        await sql<{ child: string }>`
          WITH RECURSIVE gone(rel) AS (
            SELECT r::regclass FROM unnest(${roots}::text[]) AS r
            UNION
            SELECT c.conrelid FROM pg_constraint c JOIN gone g ON c.confrelid = g.rel WHERE c.contype = 'f' AND c.confdeltype = 'c'
          )
          SELECT DISTINCT c.conrelid::regclass::text AS child
          FROM pg_constraint c
          WHERE c.contype = 'f' AND c.confrelid IN (SELECT rel FROM gone)
            AND (
              c.confdeltype NOT IN ('c', 'n', 'd')
              -- SET NULL or SET DEFAULT on a NOT NULL column fails the delete too (review 5564147181 of #318).
              OR (c.confdeltype IN ('n', 'd') AND EXISTS (
                SELECT 1 FROM pg_attribute a WHERE a.attrelid = c.conrelid AND a.attnum = ANY(c.conkey) AND a.attnotnull
              ))
            )
          ORDER BY 1`.execute(executor)
      ).rows.map((r) => r.child);
    expect(await blocking(db)).toEqual([...TEST_ORDER_CHILD_TABLES, ...TEST_ORDER_MONEY_TABLES].sort());

    // The walk is seen to work: a table two levels down, under order_charges, is caught. Rolled back.
    const rollback = new Error("rollback");
    await expect(
      db.transaction().execute(async (trx) => {
        await sql`CREATE TABLE zz_charge_note (id uuid PRIMARY KEY, order_charge_id uuid NOT NULL REFERENCES order_charges(id))`.execute(trx);
        expect(await blocking(trx)).toContain("zz_charge_note");
        // SET NULL on a NOT NULL column cannot be carried out, so it blocks; on a nullable one it does not.
        await sql`CREATE TABLE zz_status_note (id uuid PRIMARY KEY, history_id bigint NOT NULL REFERENCES order_status_history(id) ON DELETE SET NULL)`.execute(trx);
        await sql`CREATE TABLE zz_status_tag (id uuid PRIMARY KEY, history_id bigint REFERENCES order_status_history(id) ON DELETE SET NULL)`.execute(trx);
        const found = await blocking(trx);
        expect(found).toContain("zz_status_note");
        expect(found).not.toContain("zz_status_tag");
        throw rollback;
      }),
    ).rejects.toBe(rollback);
    expect((await sql<{ t: string | null }>`SELECT to_regclass('zz_charge_note')::text AS t`.execute(db)).rows[0].t).toBeNull();
    expect((await sql<{ t: string | null }>`SELECT to_regclass('zz_status_note')::text AS t`.execute(db)).rows[0].t).toBeNull();
  });
});
