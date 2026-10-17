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
const { createTestPass, deleteMerchantTestOrders, deleteTestOrder, sweepExpiredTestOrders, realOrder } = await import("@/server/order/test-orders");
const { salesReport } = await import("@/server/reports/sales");
const { buildOrderSnapshot } = await import("@/server/crm-bridge/index");
const { enqueueOrderPush, pushBlocker } = await import("@/server/pos/jobs");
const { takeOrderStock } = await import("@/server/payments/settlement");
const { takeOrderIngredients } = await import("@/server/costing/deduction");
const { createMerchantAccount } = await import("@/server/onboarding/service");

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
    await client.end();
    db = new Kysely<DB>({ dialect: new PostgresDialect({ pool: new Pool({ connectionString: testDatabaseUrl }) }) });

    // One tracked dish with stock and a recipe, a POS integration, and takeaway paid at the counter, so a
    // real order takes stock and ingredients, goes to the POS and to CRM when it is placed.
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
    const report = await salesReport(db, scope, { storeId: null, from: DAY, to: DAY, channel: null });
    expect(report.summary.orders).toBe(1);
    expect(report.summary.gross).toBe(40000);
    const counted = await db.selectFrom("orders as o").select("o.id").where("o.merchant_id", "=", MERCHANT).where(realOrder("o")).execute();
    expect(counted.map((o) => o.id)).toEqual([realOrderId]);

    const closing = await sql<{ id: string }>`SELECT close_business_day(${STORE}::uuid, ${DAY}::date, NULL, 'system') AS id`.execute(db);
    const day = await db.selectFrom("daily_closings").select(["order_count", "gross_sales"]).where("id", "=", closing.rows[0].id).executeTakeFirstOrThrow();
    expect(day).toMatchObject({ order_count: 1 });
    expect(Number(day.gross_sales)).toBe(40000);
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
});
