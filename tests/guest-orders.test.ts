import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { Kysely, PostgresDialect, sql } from "kysely";
import { Client, Pool } from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { nostroMenuGroups } from "@/lib/catalog/fixture";
import { migrate } from "@/server/db/migrations";
import type { DB } from "@/server/db/types";

vi.mock("server-only", () => ({}));
// The kitchen hook belongs to Servana Counter; here it is watched, so a test can tell it ran once per new order.
const kitchen = vi.hoisted(() => ({ calls: [] as { storeId: string; orderId: string }[] }));
vi.mock("@/server/counter/printing", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/server/counter/printing")>();
  return {
    ...actual,
    queueKitchenTicketsForOrder: async (...args: Parameters<typeof actual.queueKitchenTicketsForOrder>) => {
      kitchen.calls.push({ storeId: args[1], orderId: args[2] });
      return actual.queueKitchenTicketsForOrder(...args);
    },
  };
});

const { GuestOrderError, getGuestOrder, parseGuestOrderInput, placeGuestOrder, quoteGuestOrder } = await import("@/server/order/place");
const { guestStatusView } = await import("@/lib/ordering/status-view");
const { settle } = await import("@/server/counter/payments");
type CounterContext = import("@/server/counter/context").CounterContext;
type GuestItemInput = import("@/server/order/place").GuestItemInput;

/*
 * Guest orders from Servana Order against PostgreSQL, on Nostro Cafe's real menu (the dev seed) with
 * customizations, charges, stock and tables added the way Servana Studio would.
 *
 * Runs only with a disposable database: TEST_DATABASE_URL=postgres://... npm test
 */
const testDatabaseUrl = process.env.TEST_DATABASE_URL;

const MERCHANT = "4e0d0000-0000-4000-8000-000000000001";
const STORE = "4e0d0000-0000-4000-8000-000000000101";
// Saturday 12:00 in Jakarta.
const NOON = new Date("2026-09-26T12:00:00+07:00");
const TAKEAWAY = { kind: "store", storeCode: "TBT", channel: "takeaway" } as const;
const TABLE_1 = { kind: "table", qrToken: "dev-table-1" } as const;

describe.skipIf(!testDatabaseUrl)("Servana Order guest orders against PostgreSQL", () => {
  let db: Kysely<DB>;
  const dish: Record<string, string> = {};
  const option: Record<string, string> = {};
  const category: Record<string, string> = {};
  const printer: Record<string, string> = {};

  const setChannel = (channel: "dine_in" | "takeaway", values: { payment_timing?: string; min_order_amount?: number; is_enabled?: boolean }) =>
    db.updateTable("store_channels").set(values).where("store_id", "=", STORE).where("channel", "=", channel).execute();

  const kopi = (qty = 1, extra: Partial<GuestItemInput> = {}): GuestItemInput => ({
    dishId: dish["Kopi Susu Gula Aren"],
    qty,
    note: null,
    options: [
      { optionId: option["Less sugar"], qty: 1, options: [] },
      { optionId: option["Oat milk"], qty: 1, options: [{ optionId: option["Extra oat"], qty: 1, options: [] }] },
      { optionId: option["Extra shot"], qty: 2, options: [] },
    ],
    ...extra,
  });
  const plainItem = (name: string, qty = 1): GuestItemInput => ({ dishId: dish[name], qty, note: null, options: [] });

  const order = (items: GuestItemInput[], expectedGrandTotal: number, extra: { channel?: "dine_in" | "takeaway"; key?: string; name?: string } = {}) =>
    parseGuestOrderInput({
      idempotencyKey: extra.key ?? randomUUID(),
      channel: extra.channel ?? "takeaway",
      items,
      customerName: extra.name,
      expectedGrandTotal,
    });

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
    await client.query("INSERT INTO merchant_payment_methods (merchant_id, payment_method_code) SELECT id, 'qris' FROM merchants ON CONFLICT DO NOTHING");
    // These suites are about the order, not the contact form: their takeaway guests leave the phone empty (#164 covers the requirement).
    await client.query("UPDATE merchant_settings SET require_phone = false");
    await client.end();

    db = new Kysely<DB>({ dialect: new PostgresDialect({ pool: new Pool({ connectionString: testDatabaseUrl }) }) });

    // Nostro's menu as the dev seed loads it.
    for (const [groupIndex, group] of nostroMenuGroups.entries()) {
      const name = group.section === "Foods" || group.section === "Pastries & Cakes" ? group.category : `${group.section.replace(" Drinks", "")} · ${group.category}`;
      const cat = await db.insertInto("categories").values({ merchant_id: MERCHANT, name, sort_order: groupIndex }).returning("id").executeTakeFirstOrThrow();
      category[name] = cat.id;
      for (const [itemIndex, [plu, dishName, price, available]] of group.items.entries()) {
        const row = await db.insertInto("dishes").values({ merchant_id: MERCHANT, name: dishName, base_price: price, plu }).returning("id").executeTakeFirstOrThrow();
        dish[dishName] ??= row.id;
        await db.insertInto("category_dishes").values({ category_id: cat.id, dish_id: row.id, sort_order: itemIndex }).execute();
        if (!available) {
          await db
            .insertInto("store_dish_prices")
            .values([
              { store_id: STORE, dish_id: row.id, channel: "dine_in", is_available: false },
              { store_id: STORE, dish_id: row.id, channel: "takeaway", is_available: false },
            ])
            .execute();
        }
      }
    }

    // Customizations on Kopi Susu Gula Aren, two levels deep, as set up in Servana Studio.
    const modifier = async (name: string) =>
      (await db.insertInto("dishes").values({ merchant_id: MERCHANT, name, kind: "modifier" }).returning("id").executeTakeFirstOrThrow()).id;
    const group = async (parent: string, name: string, min: number, max: number, sort: number) =>
      (
        await db
          .insertInto("customization_groups")
          .values({ merchant_id: MERCHANT, parent_dish_id: parent, name, min_select: min, max_select: max, sort_order: sort })
          .returning("id")
          .executeTakeFirstOrThrow()
      ).id;
    const addOption = async (groupId: string, name: string, delta: number, maxQty = 1) => {
      dish[name] = await modifier(name);
      option[name] = (
        await db
          .insertInto("customization_options")
          .values({ merchant_id: MERCHANT, group_id: groupId, child_dish_id: dish[name], price_delta: delta, max_qty: maxQty })
          .returning("id")
          .executeTakeFirstOrThrow()
      ).id;
    };
    const kopiId = dish["Kopi Susu Gula Aren"];
    const sugar = await group(kopiId, "Gula", 1, 1, 0);
    await addOption(sugar, "Gula normal", 0);
    await addOption(sugar, "Less sugar", 0);
    const milk = await group(kopiId, "Susu", 0, 1, 1);
    await addOption(milk, "Oat milk", 8_000);
    const oatAmount = await group(dish["Oat milk"], "Takaran oat", 0, 1, 0);
    await addOption(oatAmount, "Extra oat", 3_000);
    const extras = await group(kopiId, "Tambahan", 0, 2, 2);
    await addOption(extras, "Extra shot", 6_000, 2);
    // A choice that belongs to another dish, to try sending it with the wrong one.
    const croissantFilling = await group(dish["Almond Chocolate Croissant"], "Hangatkan", 0, 1, 0);
    await addOption(croissantFilling, "Dihangatkan", 0);

    // PB1 on everything, service charge on dine in only, totals rounded to Rp100.
    await db
      .insertInto("charge_rules")
      .values([
        { merchant_id: MERCHANT, type: "service", code: "service", name: "Service 5%", sequence: 1, base: "subtotal", rate: "5.000", channels: ["dine_in"] },
        { merchant_id: MERCHANT, type: "tax", code: "pb1", name: "PB1 10%", sequence: 2, base: "running_total", rate: "10.000" },
      ])
      .execute();
    await db.insertInto("merchant_rounding").values({ merchant_id: MERCHANT, mode: "nearest_100" }).execute();

    // Almond Chocolate Croissant is counted; two are left.
    await db.updateTable("dishes").set({ track_stock: true }).where("id", "=", dish["Almond Chocolate Croissant"]).execute();
    await db.insertInto("stock_movements").values({ store_id: STORE, dish_id: dish["Almond Chocolate Croissant"], type: "stock_in", qty: "2" }).execute();

    // Coffee prints at the bar; everything else goes to the kitchen printer, which has no routes.
    for (const [name, address] of [["Dapur", "192.168.1.21:9100"], ["Bar", "192.168.1.22:9100"]]) {
      printer[name] = (
        await db.insertInto("printers").values({ store_id: STORE, name, role: "kitchen", connection: "lan", address, paper_width_mm: 80 }).returning("id").executeTakeFirstOrThrow()
      ).id;
    }
    const kopiCategory = (await db.selectFrom("category_dishes").select("category_id").where("dish_id", "=", kopiId).executeTakeFirstOrThrow()).category_id;
    await db.insertInto("print_routes").values({ printer_id: printer["Bar"], category_id: kopiCategory }).execute();

    // Open 07:00 to 22:00 every day.
    await db
      .insertInto("store_hours")
      .values([1, 2, 3, 4, 5, 6, 7].map((day) => ({ store_id: STORE, day_of_week: day, open_time: "07:00", close_time: "22:00" })))
      .execute();
  });

  beforeEach(async () => {
    kitchen.calls.length = 0;
    await setChannel("takeaway", { payment_timing: "pay_at_counter", min_order_amount: 0, is_enabled: true });
    await setChannel("dine_in", { payment_timing: "pay_at_counter", min_order_amount: 0, is_enabled: true });
  });

  afterAll(async () => {
    await db?.destroy();
  });

  /** Counter takes the money for a guest order paid at the counter, which sends it to the kitchen (#442, R-ORD-5-04). */
  const paidAtCounter = (orderId: string) =>
    settle(
      { db, device: { id: null, storeId: STORE, merchantId: MERCHANT }, actor: { membershipId: null, permissions: new Set() }, now: NOON, at: NOON, offline: false } as unknown as CounterContext,
      { kind: "order", id: orderId },
    );

  it("prices a takeaway cart with the store's charges and rounding before it is sent", async () => {
    const quote = await quoteGuestOrder(db, "nostro-cafe", TAKEAWAY, { channel: "takeaway", items: [kopi(2)] }, NOON);
    // Kopi Susu Gula Aren 20.000 + oat 8.000 + extra oat 3.000 + 2 extra shots 12.000 = 43.000, twice.
    expect(quote.subtotal).toBe(86_000);
    // Takeaway has no service charge; PB1 10% on 86.000.
    expect(quote.charges).toEqual([{ name: "PB1 10%", amount: 8_600, isInclusive: false }]);
    expect(quote).toMatchObject({ roundingAmount: 0, grandTotal: 94_600, payment: "counter" });
  });

  it("saves a takeaway order with every customization level, sends it to the kitchen once it is paid and records stock then", async () => {
    // 18 g of beans a coffee and 18 g an extra shot (ADR-051), at Rp250 per g.
    const beans = await db.insertInto("ingredients").values({ merchant_id: MERCHANT, name: "Biji kopi", unit: "g", pack_cost: 250_000, pack_qty_milli: 1_000_000 }).returning("id").executeTakeFirstOrThrow();
    await db
      .insertInto("recipe_lines")
      .values([dish["Kopi Susu Gula Aren"], dish["Extra shot"]].map((dishId) => ({ merchant_id: MERCHANT, dish_id: dishId, ingredient_id: beans.id, qty_milli: 18_000 })))
      .execute();
    const input = order([kopi(2), plainItem("Almond Chocolate Croissant")], 0, { name: "Sari" });
    const quote = await quoteGuestOrder(db, "nostro-cafe", TAKEAWAY, input, NOON);
    input.expectedGrandTotal = quote.grandTotal;
    const { order: placed, created } = await placeGuestOrder(db, "nostro-cafe", TAKEAWAY, input, NOON);

    expect(created).toBe(true);
    expect(placed).toMatchObject({ status: "placed", paymentStatus: "pay_at_counter", channel: "takeaway", tableCode: null, grandTotal: quote.grandTotal });
    expect(placed.orderNo).toMatch(/\d{3}$/);
    expect(placed.items[0]).toMatchObject({ name: "Kopi Susu Gula Aren", qty: 2, lineTotal: 86_000, options: ["Less sugar", "Oat milk", "Extra shot", "Extra oat"], optionQtys: [1, 1, 2, 1] });
    // Paid at the counter: nothing reaches the kitchen, stock or ingredients until Counter has the money (#442).
    expect(kitchen.calls).toEqual([]);

    const row = await db.selectFrom("orders").selectAll().where("id", "=", placed.id).executeTakeFirstOrThrow();
    expect(row).toMatchObject({ source: "web", merchant_id: MERCHANT, store_id: STORE, device_id: null, created_by: null, customer_name: "Sari", kitchen_awaits_payment: true });
    const croissants = async () =>
      Number((await db.selectFrom("store_stock").select("qty_on_hand").where("store_id", "=", STORE).where("dish_id", "=", dish["Almond Chocolate Croissant"]).executeTakeFirstOrThrow()).qty_on_hand);
    expect(await croissants()).toBe(2);
    expect(await db.selectFrom("ingredient_movements").select("id").where("order_id", "=", placed.id).execute()).toEqual([]);
    expect(await db.selectFrom("print_jobs").select("id").where("order_id", "=", placed.id).execute()).toEqual([]);
    const items = await db
      .selectFrom("order_items")
      .select(["id", "parent_order_item_id", "depth", "name_snapshot", "qty", "unit_price", "line_total"])
      .where("order_id", "=", placed.id)
      .execute();
    const byName = Object.fromEntries(items.map((item) => [item.name_snapshot, item]));
    // Quantities multiply down the tree: 2 coffees, 2 oat milks, 2 extra oats, 4 extra shots.
    expect(byName["Kopi Susu Gula Aren"]).toMatchObject({ depth: 0, qty: 2, parent_order_item_id: null });
    expect(byName["Oat milk"]).toMatchObject({ depth: 1, qty: 2, parent_order_item_id: byName["Kopi Susu Gula Aren"].id });
    expect(byName["Extra oat"]).toMatchObject({ depth: 2, qty: 2, parent_order_item_id: byName["Oat milk"].id, line_total: "6000" });
    expect(byName["Extra shot"]).toMatchObject({ depth: 1, qty: 4, line_total: "24000" });
    const charges = await db.selectFrom("order_charges").select(["name", "amount"]).where("order_id", "=", placed.id).execute();
    expect(charges).toEqual([{ name: "PB1 10%", amount: String(quote.charges[0].amount) }]);

    const history = await db.selectFrom("order_status_history").select(["to_status", "actor_type"]).where("order_id", "=", placed.id).execute();
    expect(history).toEqual([{ to_status: "placed", actor_type: "customer" }]);

    await paidAtCounter(placed.id);
    expect(await croissants()).toBe(1);
    // Paid, so it went to the kitchen: 2 coffees and 4 extra shots took their beans now.
    const beansTaken = await db.selectFrom("ingredient_movements").select(["order_item_id", "qty_milli", "value"]).where("order_id", "=", placed.id).execute();
    expect(beansTaken.map((m) => [m.order_item_id, m.qty_milli, m.value]).sort()).toEqual(
      [
        [byName["Kopi Susu Gula Aren"].id, "-36000", "-9000"],
        [byName["Extra shot"].id, "-72000", "-18000"],
      ].sort(),
    );

    // One ticket per station: the coffee with its choices at the bar, the croissant in the kitchen.
    const jobs = await db.selectFrom("print_jobs").select(["printer_id", "type", "status", "document", "device_id"]).where("order_id", "=", placed.id).execute();
    expect(jobs).toHaveLength(2);
    const bar = jobs.find((job) => job.printer_id === printer["Bar"])!;
    expect(bar).toMatchObject({ type: "kitchen_ticket", status: "queued", device_id: null });
    expect(bar.document).toMatchObject({
      kind: "kitchen_ticket",
      station: "Bar",
      orderNo: placed.orderNo,
      channel: "takeaway",
      customerName: "Sari",
      items: [
        {
          qty: 2,
          name: "Kopi Susu Gula Aren",
          options: [
            { qty: 1, name: "Less sugar" },
            { qty: 1, name: "Oat milk", options: [{ qty: 1, name: "Extra oat" }] },
            { qty: 2, name: "Extra shot" },
          ],
        },
      ],
    });
    expect(jobs.find((job) => job.printer_id === printer["Dapur"])!.document).toMatchObject({ station: "Dapur", items: [{ qty: 1, name: "Almond Chocolate Croissant" }] });

    // Asked again (a retry, or Counter at the same moment), nothing prints twice.
    const { queueKitchenTicketsForOrder } = await import("@/server/counter/printing");
    await Promise.all([queueKitchenTicketsForOrder(db, STORE, placed.id, NOON), queueKitchenTicketsForOrder(db, STORE, placed.id, NOON)]);
    expect(await db.selectFrom("print_jobs").select("id").where("order_id", "=", placed.id).execute()).toHaveLength(2);
  });

  it("returns the same order for a repeated or double-tapped checkout, and prints it once when paid", async () => {
    const quote = await quoteGuestOrder(db, "nostro-cafe", TAKEAWAY, { channel: "takeaway", items: [plainItem("Ice Americano")] }, NOON);
    const input = order([plainItem("Ice Americano")], quote.grandTotal);
    const [first, second] = await Promise.all([
      placeGuestOrder(db, "nostro-cafe", TAKEAWAY, input, NOON),
      placeGuestOrder(db, "nostro-cafe", TAKEAWAY, input, NOON),
    ]);
    expect(first.order.id).toBe(second.order.id);
    expect([first.created, second.created].sort()).toEqual([false, true]);
    const again = await placeGuestOrder(db, "nostro-cafe", TAKEAWAY, input, NOON);
    expect(again).toMatchObject({ created: false, order: { id: first.order.id } });

    const rows = await db.selectFrom("orders").select("id").where("idempotency_key", "=", input.idempotencyKey).execute();
    expect(rows).toHaveLength(1);
    // Held for its payment at the counter (#442); paid, it prints once.
    expect(kitchen.calls).toEqual([]);
    await paidAtCounter(first.order.id);
    expect(await db.selectFrom("print_jobs").select("id").where("order_id", "=", first.order.id).execute()).toHaveLength(1);
  });

  it("prices each cart line in the quote, so checkout shows the price the total is made of (#389)", async () => {
    const americano = dish["Ice Americano"];
    const before = (await db.selectFrom("dishes").select("base_price").where("id", "=", americano).executeTakeFirstOrThrow()).base_price;
    const cart = { channel: "takeaway" as const, items: [kopi(2), plainItem("Ice Americano", 3)] };
    const first = await quoteGuestOrder(db, "nostro-cafe", TAKEAWAY, cart, NOON);
    expect(first.lineTotals).toEqual([86_000, Number(before) * 3]);
    expect(first.lineTotals.reduce((a, b) => a + b, 0)).toBe(first.subtotal);
    try {
      // The owner raises the price while the guest is on the cart page.
      await db.updateTable("dishes").set({ base_price: Number(before) + 3_000 }).where("id", "=", americano).execute();
      const second = await quoteGuestOrder(db, "nostro-cafe", TAKEAWAY, cart, NOON);
      expect(second.lineTotals).toEqual([86_000, (Number(before) + 3_000) * 3]);
      expect(second.lineTotals.reduce((a, b) => a + b, 0)).toBe(second.subtotal);
    } finally {
      await db.updateTable("dishes").set({ base_price: before }).where("id", "=", americano).execute();
    }
  });

  it("refuses a total the guest did not see, and saves nothing", async () => {
    const input = order([plainItem("Ice Americano")], 1_000);
    const error = await errorOf(placeGuestOrder(db, "nostro-cafe", TAKEAWAY, input, NOON));
    expect(error.code).toBe("price_changed");
    expect(error.details).toMatchObject({ expectedGrandTotal: 1_000, grandTotal: expect.any(Number) });
    expect(await db.selectFrom("orders").select("id").where("idempotency_key", "=", input.idempotencyKey).execute()).toHaveLength(0);
    expect(kitchen.calls).toEqual([]);
  });

  it("caps how many web orders one store takes, whatever address they come from, and still returns a repeat", async () => {
    const quote = await quoteGuestOrder(db, "nostro-cafe", TAKEAWAY, { channel: "takeaway", items: [plainItem("Ice Americano")] }, NOON);
    const placed = order([plainItem("Ice Americano")], quote.grandTotal);
    await placeGuestOrder(db, "nostro-cafe", TAKEAWAY, placed, NOON);
    // The store has taken its whole budget for this window.
    const full = Array.from({ length: 300 }, () => ({ kind: "guest_order_store", subject: STORE, occurred_at: NOON }));
    await db.insertInto("rate_events").values(full).execute();
    try {
      const error = await errorOf(placeGuestOrder(db, "nostro-cafe", TAKEAWAY, order([plainItem("Ice Americano")], quote.grandTotal), NOON));
      expect(error).toMatchObject({ code: "rate_limited", status: 429 });
      // A checkout that already went through is still answered.
      expect(await placeGuestOrder(db, "nostro-cafe", TAKEAWAY, placed, NOON)).toMatchObject({ created: false });
    } finally {
      await db.deleteFrom("rate_events").where("kind", "=", "guest_order_store").execute();
    }
  });

  it("checks customizations against the menu in the database", async () => {
    const noSugar = kopi(1, { options: [{ optionId: option["Oat milk"], qty: 1, options: [] }] });
    expect((await errorOf(placeGuestOrder(db, "nostro-cafe", TAKEAWAY, order([noSugar], 0), NOON))).code).toBe("invalid_choice");

    const otherDish = kopi(1, { options: [{ optionId: option["Gula normal"], qty: 1, options: [] }, { optionId: option["Dihangatkan"], qty: 1, options: [] }] });
    expect((await errorOf(placeGuestOrder(db, "nostro-cafe", TAKEAWAY, order([otherDish], 0), NOON))).code).toBe("invalid_choice");

    const tooManyShots = kopi(1, { options: [{ optionId: option["Gula normal"], qty: 1, options: [] }, { optionId: option["Extra shot"], qty: 3, options: [] }] });
    expect((await errorOf(placeGuestOrder(db, "nostro-cafe", TAKEAWAY, order([tooManyShots], 0), NOON))).code).toBe("invalid_choice");
  });

  it("refuses dishes that are switched off, sold out or off their schedule", async () => {
    const unavailable = nostroMenuGroups.flatMap((g) => g.items).find(([, , , available]) => !available)![1];
    expect((await errorOf(placeGuestOrder(db, "nostro-cafe", TAKEAWAY, order([plainItem(unavailable)], 0), NOON))).code).toBe("unavailable");

    // One croissant left after the earlier order; two cannot be sold.
    const error = await errorOf(placeGuestOrder(db, "nostro-cafe", TAKEAWAY, order([plainItem("Almond Chocolate Croissant", 2)], 0), NOON));
    expect(error).toMatchObject({ code: "unavailable", message: "Stok Almond Chocolate Croissant tinggal 1." });

    // Ice Americano only sells in the morning.
    await db.insertInto("menu_schedules").values({ dish_id: dish["Ice Americano"], day_of_week: 6, start_time: "07:00", end_time: "11:00" }).execute();
    expect((await errorOf(quoteGuestOrder(db, "nostro-cafe", TAKEAWAY, { channel: "takeaway", items: [plainItem("Ice Americano")] }, NOON))).code).toBe("unavailable");
    await db.deleteFrom("menu_schedules").where("dish_id", "=", dish["Ice Americano"]).execute();
  });

  it("follows the store's pause, hours, e-menu mode, minimum and payment settings", async () => {
    const cart = { channel: "takeaway" as const, items: [plainItem("Ice Americano")] };
    const quote = (at = NOON, entry: Parameters<typeof quoteGuestOrder>[2] = TAKEAWAY, c: Parameters<typeof quoteGuestOrder>[3] = cart) =>
      errorOf(quoteGuestOrder(db, "nostro-cafe", entry, c, at));

    await db.insertInto("store_settings").values({ store_id: STORE, is_paused: true }).onConflict((oc) => oc.column("store_id").doUpdateSet({ is_paused: true })).execute();
    expect(await quote()).toMatchObject({ code: "paused", details: undefined });
    // The merchant's note for guests comes back with the refusal.
    await db.updateTable("store_settings").set({ pause_message: "Dapur sedang dibersihkan" }).where("store_id", "=", STORE).execute();
    expect(await quote()).toMatchObject({ code: "paused", details: { message: "Dapur sedang dibersihkan" } });
    await db.updateTable("store_settings").set({ is_paused: false, pause_message: null }).where("store_id", "=", STORE).execute();

    expect(await quote(new Date("2026-09-26T23:00:00+07:00"))).toMatchObject({ code: "closed", details: { reason: "outside_hours" } });
    expect((await quote(new Date("2026-09-26T23:00:00+07:00"))).details).not.toHaveProperty("message");
    await db.insertInto("store_closures").values({ store_id: STORE, closed_on: "2026-09-26" as unknown as Date, guest_message: "Libur pegawai" }).execute();
    expect(await quote()).toMatchObject({ code: "closed", details: { reason: "closed_day", message: "Libur pegawai" } });
    await db.deleteFrom("store_closures").where("store_id", "=", STORE).execute();

    await db.updateTable("store_settings").set({ web_ordering_mode: "view_only" }).where("store_id", "=", STORE).execute();
    expect((await quote()).code).toBe("view_only");
    await db.updateTable("store_settings").set({ web_ordering_mode: null }).where("store_id", "=", STORE).execute();

    await setChannel("takeaway", { min_order_amount: 50_000 });
    expect((await quote()).code).toBe("below_minimum");
    await setChannel("takeaway", { min_order_amount: 0 });

    // Paid online first without a connected gateway: paid at the counter for now (ADR-034), but only
    // while the till can take the money (review 5566073407 of #201).
    await setChannel("takeaway", { payment_timing: "pay_per_order" });
    const cash = () => db.updateTable("merchant_payment_methods").where("merchant_id", "=", MERCHANT).where("payment_method_code", "=", "cash_at_counter");
    await cash().set({ is_enabled: false }).execute();
    expect(await quote()).toMatchObject({ code: "no_payment" });
    await cash().set({ is_enabled: true }).execute();
    expect((await quoteGuestOrder(db, "nostro-cafe", TAKEAWAY, cart, NOON)).payment).toBe("counter");

    // Dine in is not on a takeaway link.
    expect((await quote(NOON, TAKEAWAY, { channel: "dine_in", items: [plainItem("Ice Americano")] })).code).toBe("channel_unavailable");
  });

  it("puts table orders on the table's open bill, one bill per table", async () => {
    await setChannel("dine_in", { payment_timing: "open_bill" });
    const cart = { channel: "dine_in" as const, items: [plainItem("Ice Americano")] };
    const quote = await quoteGuestOrder(db, "nostro-cafe", TABLE_1, cart, NOON);
    // Dine in: service 5% on the subtotal, then PB1 on the running total, rounded to Rp100.
    expect(quote).toMatchObject({ payment: "bill" });
    expect(quote.charges.map((c) => c.name)).toEqual(["Service 5%", "PB1 10%"]);

    const first = await placeGuestOrder(db, "nostro-cafe", TABLE_1, order(cart.items, quote.grandTotal, { channel: "dine_in" }), NOON);
    const second = await placeGuestOrder(db, "nostro-cafe", TABLE_1, order(cart.items, quote.grandTotal, { channel: "dine_in" }), NOON);
    expect(first.order).toMatchObject({ paymentStatus: "on_bill", tableCode: "1" });

    const rows = await db.selectFrom("orders").select(["source", "table_session_id", "grand_total"]).where("id", "in", [first.order.id, second.order.id]).execute();
    expect(rows.map((r) => r.source)).toEqual(["qr_table", "qr_table"]);
    expect(rows[0].table_session_id).toBe(rows[1].table_session_id);
    const session = await db.selectFrom("table_sessions").selectAll().where("id", "=", rows[0].table_session_id!).executeTakeFirstOrThrow();
    expect(session).toMatchObject({ status: "open", opened_via: "qr", grand_total: String(quote.grandTotal * 2) });
    expect(kitchen.calls).toHaveLength(2);
  });

  it("keeps the table on a pay-at-counter table order and refuses a rotated table QR", async () => {
    const cart = { channel: "dine_in" as const, items: [plainItem("Ice Americano")] };
    const quote = await quoteGuestOrder(db, "nostro-cafe", TABLE_1, cart, NOON);
    expect(quote.payment).toBe("counter");
    const placed = await placeGuestOrder(db, "nostro-cafe", TABLE_1, order(cart.items, quote.grandTotal, { channel: "dine_in" }), NOON);
    expect(placed.order).toMatchObject({ paymentStatus: "pay_at_counter", tableCode: "1" });

    const stale = await errorOf(placeGuestOrder(db, "nostro-cafe", { kind: "table", qrToken: "rotated-token" }, order(cart.items, quote.grandTotal, { channel: "dine_in" }), NOON));
    expect(stale.code).toBe("table_unavailable");
  });

  // #647: a table QR that does not resolve must not leave the guest able to order without a table, on any
  // channel the store has open (takeaway is the one a walk-in order would use), quote or order.
  it("leaves no order without a table behind a dead table QR", async () => {
    const before = await db.selectFrom("orders").select(({ fn }) => fn.countAll<string>().as("n")).executeTakeFirstOrThrow();
    for (const qrToken of ["rotated-token", "-"]) {
      const request = { kind: "table", qrToken } as const;
      for (const channel of ["takeaway", "dine_in"] as const) {
        const cart = { channel, items: [plainItem("Ice Americano")] };
        expect((await errorOf(quoteGuestOrder(db, "nostro-cafe", request, cart, NOON))).code).toBe("table_unavailable");
        expect((await errorOf(placeGuestOrder(db, "nostro-cafe", request, order(cart.items, 0, { channel }), NOON))).code).toBe("table_unavailable");
      }
    }
    const after = await db.selectFrom("orders").select(({ fn }) => fn.countAll<string>().as("n")).executeTakeFirstOrThrow();
    expect(after.n).toBe(before.n);
  });

  // Review 5567146154 of #361: a table QR at a counter dine-in store opens the store link (#139), but the
  // guest still scanned a QR in the store. The table exemption from contact details (ADR-018) holds, and
  // the order is a QR order without a table, not a web order.
  // One field for the exemption (#382 review 5569338115): a real table is exempt on every mode it offers.
  it("lists every mode of a real table QR as exempt from the store's contact rules, and places an order there without them", async () => {
    const { loadOrderPage } = await import("@/server/order/menu");
    await db.updateTable("merchant_settings").set({ require_name: true, require_phone: true }).where("merchant_id", "=", MERCHANT).execute();
    try {
      const page = await loadOrderPage(db, "nostro-cafe", TABLE_1);
      expect(page?.entry.table).not.toBeNull();
      expect(page?.tenant.contact).toEqual({ nameRequired: true, phoneRequired: true });
      expect(page?.tenant.contactExemptModes).toContain("DINE_IN");
      for (const mode of page?.tenant.serviceModes ?? []) expect(page?.tenant.contactExemptModes).toContain(mode);

      const cart = { channel: "dine_in" as const, items: [plainItem("Ice Americano")] };
      const quote = await quoteGuestOrder(db, "nostro-cafe", TABLE_1, cart, NOON);
      const placed = await placeGuestOrder(db, "nostro-cafe", TABLE_1, order(cart.items, quote.grandTotal, { channel: "dine_in" }), NOON);
      const row = await db.selectFrom("orders").select(["source", "customer_phone", "customer_name"]).where("id", "=", placed.order.id).executeTakeFirstOrThrow();
      expect(row).toMatchObject({ source: "qr_table", customer_phone: null });
    } finally {
      await db.updateTable("merchant_settings").set({ require_name: false, require_phone: false }).where("merchant_id", "=", MERCHANT).execute();
    }
  });

  it("keeps the QR facts of a table QR at a counter dine-in store: no contact asked for dine-in, source qr_table, no table", async () => {
    const { loadOrderPage } = await import("@/server/order/menu");
    await db.updateTable("store_channels").set({ dine_in_mode: "counter" }).where("store_id", "=", STORE).where("channel", "=", "dine_in").execute();
    await db.updateTable("merchant_settings").set({ require_name: true, require_phone: true }).where("merchant_id", "=", MERCHANT).execute();
    try {
      const page = await loadOrderPage(db, "nostro-cafe", TABLE_1);
      expect(page?.entry.table).toBeNull();
      // The store's rules stay on the page; only dine-in is exempt (ADR-018 covers guests at a table).
      expect(page?.tenant.contact).toEqual({ nameRequired: true, phoneRequired: true });
      expect(page?.tenant.contactExemptModes).toEqual(["DINE_IN"]);

      const cart = { channel: "dine_in" as const, items: [plainItem("Ice Americano")] };
      const quote = await quoteGuestOrder(db, "nostro-cafe", TABLE_1, cart, NOON);
      const placed = await placeGuestOrder(db, "nostro-cafe", TABLE_1, order(cart.items, quote.grandTotal, { channel: "dine_in" }), NOON);
      expect(placed.order).toMatchObject({ tableCode: null });
      const row = await db.selectFrom("orders").select(["source", "table_id", "table_session_id", "customer_phone"]).where("id", "=", placed.order.id).executeTakeFirstOrThrow();
      expect(row).toEqual({ source: "qr_table", table_id: null, table_session_id: null, customer_phone: null });

      // Takeaway on the same link is not a guest at a table: the store's contact rules apply.
      const takeaway = { channel: "takeaway" as const, items: [plainItem("Ice Americano")] };
      const takeawayQuote = await quoteGuestOrder(db, "nostro-cafe", TABLE_1, takeaway, NOON);
      expect(await errorOf(placeGuestOrder(db, "nostro-cafe", TABLE_1, order(takeaway.items, takeawayQuote.grandTotal), NOON))).toMatchObject({
        code: "invalid_input",
        details: { field: "customerName" },
      });
      expect(
        await errorOf(placeGuestOrder(db, "nostro-cafe", TABLE_1, order(takeaway.items, takeawayQuote.grandTotal, { name: "Budi" }), NOON)),
      ).toMatchObject({ code: "invalid_input", details: { field: "customerPhone" } });
      const withPhone = await placeGuestOrder(
        db,
        "nostro-cafe",
        TABLE_1,
        parseGuestOrderInput({ idempotencyKey: randomUUID(), channel: "takeaway", items: takeaway.items, customerName: "Budi", customerPhone: "081234567890", expectedGrandTotal: takeawayQuote.grandTotal }),
        NOON,
      );
      const takeawayRow = await db.selectFrom("orders").select(["source", "table_id"]).where("id", "=", withPhone.order.id).executeTakeFirstOrThrow();
      expect(takeawayRow).toEqual({ source: "qr_table", table_id: null });

      // The store's own link still asks, as before.
      const link = await loadOrderPage(db, "nostro-cafe", { kind: "chosen", storeCode: (await db.selectFrom("stores").select("code").where("id", "=", STORE).executeTakeFirstOrThrow()).code });
      expect(link?.tenant.contact).toEqual({ nameRequired: true, phoneRequired: true });
      expect(link?.tenant.contactExemptModes).toEqual([]);
    } finally {
      await db.updateTable("store_channels").set({ dine_in_mode: "table_qr" }).where("store_id", "=", STORE).where("channel", "=", "dine_in").execute();
      await db.updateTable("merchant_settings").set({ require_name: false, require_phone: false }).where("merchant_id", "=", MERCHANT).execute();
    }
  });

  it("refuses a cart filled at another store, in the quote and when saving, and saves nothing (#417)", async () => {
    const items = [plainItem("Ice Americano")];
    const quote = await quoteGuestOrder(db, "nostro-cafe", TAKEAWAY, { channel: "takeaway", items, storeId: STORE }, NOON);
    // The cookie now points at this store, while the tab still holds a cart from another one.
    const elsewhere = randomUUID();
    expect((await errorOf(quoteGuestOrder(db, "nostro-cafe", TAKEAWAY, { channel: "takeaway", items, storeId: elsewhere }, NOON)))?.code).toBe("store_changed");
    const before = await db.selectFrom("orders").select((eb) => eb.fn.countAll<string>().as("n")).executeTakeFirstOrThrow();
    const input = { ...order(items, quote.grandTotal), storeId: elsewhere };
    expect((await errorOf(placeGuestOrder(db, "nostro-cafe", TAKEAWAY, input, NOON)))?.code).toBe("store_changed");
    const after = await db.selectFrom("orders").select((eb) => eb.fn.countAll<string>().as("n")).executeTakeFirstOrThrow();
    expect(after.n).toBe(before.n);
    // The same cart sent with its own store goes through.
    const { order: placed } = await placeGuestOrder(db, "nostro-cafe", TAKEAWAY, { ...order(items, quote.grandTotal), storeId: STORE }, NOON);
    expect((await db.selectFrom("orders").select("store_id").where("id", "=", placed.id).executeTakeFirstOrThrow()).store_id).toBe(STORE);
  });

  it("refuses a cart filled at another table or away from a table, and saves nothing (#473)", async () => {
    const table = await db.selectFrom("dining_tables").select("id").where("qr_token", "=", TABLE_1.qrToken).executeTakeFirstOrThrow();
    const items = [plainItem("Ice Americano")];
    const quote = await quoteGuestOrder(db, "nostro-cafe", TABLE_1, { channel: "dine_in", items, tableId: table.id }, NOON);
    // The cookie now points at this table, while the tab holds another table's cart or a takeaway cart.
    for (const tableId of [randomUUID(), null]) {
      expect((await errorOf(quoteGuestOrder(db, "nostro-cafe", TABLE_1, { channel: "dine_in", items, tableId }, NOON)))?.code).toBe("table_changed");
    }
    // A table's cart sent after the cookie fell back to the takeaway link.
    expect((await errorOf(quoteGuestOrder(db, "nostro-cafe", TAKEAWAY, { channel: "takeaway", items, tableId: table.id }, NOON)))?.code).toBe("table_changed");
    const before = await db.selectFrom("orders").select((eb) => eb.fn.countAll<string>().as("n")).executeTakeFirstOrThrow();
    const input = { ...order(items, quote.grandTotal, { channel: "dine_in" }), tableId: randomUUID() };
    expect((await errorOf(placeGuestOrder(db, "nostro-cafe", TABLE_1, input, NOON)))?.code).toBe("table_changed");
    expect((await db.selectFrom("orders").select((eb) => eb.fn.countAll<string>().as("n")).executeTakeFirstOrThrow()).n).toBe(before.n);
    // The same cart sent with its own table goes onto that table.
    const { order: placed } = await placeGuestOrder(db, "nostro-cafe", TABLE_1, { ...order(items, quote.grandTotal, { channel: "dine_in" }), tableId: table.id }, NOON);
    expect((await db.selectFrom("orders").select("table_id").where("id", "=", placed.id).executeTakeFirstOrThrow()).table_id).toBe(table.id);
  });

  it("returns the placed order to a retry with the same key after the table or link changed (#479 review)", async () => {
    const table = await db.selectFrom("dining_tables").select("id").where("qr_token", "=", TABLE_1.qrToken).executeTakeFirstOrThrow();
    const items = [plainItem("Ice Americano")];
    const quote = await quoteGuestOrder(db, "nostro-cafe", TABLE_1, { channel: "dine_in", items, tableId: table.id }, NOON);
    const input = { ...order(items, quote.grandTotal, { channel: "dine_in" }), storeId: STORE, tableId: table.id };
    const { order: placed, created } = await placeGuestOrder(db, "nostro-cafe", TABLE_1, input, NOON);
    expect(created).toBe(true);
    // The answer was lost; meanwhile another tab scanned table 2, or opened the store's takeaway link.
    for (const entry of [{ kind: "table", qrToken: "dev-table-2" } as const, TAKEAWAY]) {
      const retry = await placeGuestOrder(db, "nostro-cafe", entry, input, NOON);
      expect(retry).toMatchObject({ created: false, order: { id: placed.id } });
    }
  });

  it("shows a guest order only under its own merchant", async () => {
    const quote = await quoteGuestOrder(db, "nostro-cafe", TAKEAWAY, { channel: "takeaway", items: [plainItem("Ice Americano")] }, NOON);
    const { order: placed } = await placeGuestOrder(db, "nostro-cafe", TAKEAWAY, order([plainItem("Ice Americano")], quote.grandTotal), NOON);
    expect(await getGuestOrder(db, MERCHANT, placed.id)).toMatchObject({ id: placed.id });
    expect(await getGuestOrder(db, randomUUID(), placed.id)).toBeNull();
  });

  it("tells the guest page how much of a refund is still pending, so a card refund is not called returned (#387)", async () => {
    const quote = await quoteGuestOrder(db, "nostro-cafe", TAKEAWAY, { channel: "takeaway", items: [plainItem("Ice Americano")] }, NOON);
    const { order: placed } = await placeGuestOrder(db, "nostro-cafe", TAKEAWAY, order([plainItem("Ice Americano")], quote.grandTotal), NOON);
    expect((await getGuestOrder(db, MERCHANT, placed.id))!.refundPending).toBe(0);
    const method = await db.selectFrom("merchant_payment_methods").select("id").where("merchant_id", "=", MERCHANT).executeTakeFirstOrThrow();
    const payment = await db
      .insertInto("payments")
      .values({ order_id: placed.id, merchant_payment_method_id: method.id, amount: quote.grandTotal, status: "paid", reference_no: "EDC12345", idempotency_key: `edc-${placed.id}` })
      .returning("id")
      .executeTakeFirstOrThrow();
    // An EDC refund is written pending and returned by hand in the bank's dashboard (ADR-034).
    const refund = await db
      .insertInto("refunds")
      .values({ order_id: placed.id, payment_id: payment.id, amount: quote.grandTotal, reason: "Salah pesan", status: "pending" })
      .returning("id")
      .executeTakeFirstOrThrow();
    await db.updateTable("orders").set({ payment_status: "refunded" }).where("id", "=", placed.id).execute();
    expect(await getGuestOrder(db, MERCHANT, placed.id)).toMatchObject({ paymentStatus: "refunded", refundPending: quote.grandTotal });
    await db.updateTable("refunds").set({ status: "succeeded", completed_at: new Date() }).where("id", "=", refund.id).execute();
    expect((await getGuestOrder(db, MERCHANT, placed.id))!.refundPending).toBe(0);
  });

  it("names a placed order in English for a guest on EN, while the order keeps its Indonesian names", async () => {
    const childOf = async (optionId: string) =>
      (await db.selectFrom("customization_options").select("child_dish_id").where("id", "=", optionId).executeTakeFirstOrThrow()).child_dish_id;
    const oat = await childOf(option["Oat milk"]);
    await db.updateTable("dishes").set({ name_en: "Palm Sugar Latte" }).where("id", "=", dish["Kopi Susu Gula Aren"]).execute();
    await db.updateTable("dishes").set({ name_en: "Oat milk (vegan)" }).where("id", "=", oat).execute();
    try {
      const items = [kopi(1), plainItem("Ice Americano")];
      const quote = await quoteGuestOrder(db, "nostro-cafe", TAKEAWAY, { channel: "takeaway", items }, NOON);
      const { order: placed } = await placeGuestOrder(db, "nostro-cafe", TAKEAWAY, order(items, quote.grandTotal), NOON);

      const seen = (await getGuestOrder(db, MERCHANT, placed.id))!;
      expect(seen.items[0]).toMatchObject({
        name: "Kopi Susu Gula Aren",
        options: ["Less sugar", "Oat milk", "Extra shot", "Extra oat"],
        // Per field: options without English keep their saved name.
        en: { name: "Palm Sugar Latte", options: ["Less sugar", "Oat milk (vegan)", "Extra shot", "Extra oat"] },
      });
      expect(seen.items[1]).toMatchObject({ name: "Ice Americano", en: null });
      const snapshots = await db.selectFrom("order_items").select("name_snapshot").where("order_id", "=", placed.id).execute();
      expect(snapshots.map((row) => row.name_snapshot)).not.toContain("Palm Sugar Latte");
      expect(snapshots.map((row) => row.name_snapshot)).toContain("Kopi Susu Gula Aren");
    } finally {
      await db.updateTable("dishes").set({ name_en: null }).where("id", "in", [dish["Kopi Susu Gula Aren"], oat]).execute();
    }
  });

  it("keeps the guest's phone number as E.164 so CRM can credit the points, and refuses one that is not a number", async () => {
    const quote = await quoteGuestOrder(db, "nostro-cafe", TAKEAWAY, { channel: "takeaway", items: [plainItem("Ice Americano")] }, NOON);
    const input = { idempotencyKey: randomUUID(), channel: "takeaway", items: [plainItem("Ice Americano")], expectedGrandTotal: quote.grandTotal };
    const { order: placed } = await placeGuestOrder(db, "nostro-cafe", TAKEAWAY, parseGuestOrderInput({ ...input, customerPhone: "0812-3456-7890" }), NOON);
    const saved = await db.selectFrom("orders").select(["customer_phone"]).where("id", "=", placed.id).executeTakeFirstOrThrow();
    expect(saved.customer_phone).toBe("+6281234567890");
    // The guest's own page never shows it back.
    expect(JSON.stringify(await getGuestOrder(db, MERCHANT, placed.id))).not.toContain("81234567890");

    expect(parseGuestOrderInput({ ...input, customerPhone: "  " }).customerPhone).toBeNull();
    for (const bad of ["12345", "bukan nomor", "0812345678901234567890"]) {
      expect(() => parseGuestOrderInput({ ...input, customerPhone: bad })).toThrow(expect.objectContaining({ code: "invalid_input", details: { field: "customerPhone" } }));
    }
  });

  it("refuses a line above the store's maximum per dish, in the quote and when saving, and saves nothing (#216)", async () => {
    // The merchant's default is 20 ("Jumlah maksimal per item" in Studio).
    const cart = (qty: number) => ({ channel: "takeaway" as const, items: [plainItem("Ice Americano", qty)] });
    const atLimit = await quoteGuestOrder(db, "nostro-cafe", TAKEAWAY, cart(20), NOON);
    expect(await errorOf(quoteGuestOrder(db, "nostro-cafe", TAKEAWAY, cart(21), NOON))).toMatchObject({
      code: "qty_limit",
      status: 422,
      details: { dishId: dish["Ice Americano"], qty: 21, maxQty: 20 },
    });
    const over = order([plainItem("Ice Americano", 21)], atLimit.grandTotal);
    expect((await errorOf(placeGuestOrder(db, "nostro-cafe", TAKEAWAY, over, NOON))).code).toBe("qty_limit");
    expect(await db.selectFrom("orders").select("id").where("idempotency_key", "=", over.idempotencyKey).execute()).toHaveLength(0);
    expect(kitchen.calls).toEqual([]);
    // Exactly the limit is still accepted.
    expect((await placeGuestOrder(db, "nostro-cafe", TAKEAWAY, order(cart(20).items, atLimit.grandTotal), NOON)).created).toBe(true);

    // The store's own setting wins over the merchant's.
    await db
      .insertInto("store_settings")
      .values({ store_id: STORE, max_qty_per_item: 5 })
      .onConflict((oc) => oc.column("store_id").doUpdateSet({ max_qty_per_item: 5 }))
      .execute();
    try {
      expect(await errorOf(quoteGuestOrder(db, "nostro-cafe", TAKEAWAY, cart(6), NOON))).toMatchObject({ code: "qty_limit", details: { maxQty: 5 } });
      expect((await quoteGuestOrder(db, "nostro-cafe", TAKEAWAY, cart(5), NOON)).grandTotal).toBeGreaterThan(0);
    } finally {
      await db.updateTable("store_settings").set({ max_qty_per_item: null }).where("store_id", "=", STORE).execute();
    }
  });

  it("counts the maximum per dish over every line of the dish, whatever the note or choices (#216)", async () => {
    // Merchant default 20: 12 plain plus 9 "tanpa es" is 21 of one dish, though each line is under 20.
    const iced = (qty: number, note: string | null) => ({ ...plainItem("Ice Americano", qty), note });
    const split = { channel: "takeaway" as const, items: [iced(12, null), iced(9, "tanpa es")] };
    expect(await errorOf(quoteGuestOrder(db, "nostro-cafe", TAKEAWAY, split, NOON))).toMatchObject({
      code: "qty_limit",
      details: { dishId: dish["Ice Americano"], qty: 21, maxQty: 20 },
    });
    const atLimit = await quoteGuestOrder(db, "nostro-cafe", TAKEAWAY, { ...split, items: [iced(12, null), iced(8, "tanpa es")] }, NOON);
    const over = order(split.items, atLimit.grandTotal);
    expect((await errorOf(placeGuestOrder(db, "nostro-cafe", TAKEAWAY, over, NOON))).code).toBe("qty_limit");
    expect(await db.selectFrom("orders").select("id").where("idempotency_key", "=", over.idempotencyKey).execute()).toHaveLength(0);

    // Two lines of one dish with different choices count together too; another dish has its own count.
    const kopiOat = kopi(10);
    const kopiPlain = kopi(11, { options: [{ optionId: option["Less sugar"], qty: 1, options: [] }] });
    expect(await errorOf(quoteGuestOrder(db, "nostro-cafe", TAKEAWAY, { channel: "takeaway", items: [kopiOat, kopiPlain] }, NOON))).toMatchObject({
      code: "qty_limit",
      details: { dishId: dish["Kopi Susu Gula Aren"], qty: 21 },
    });
    expect((await quoteGuestOrder(db, "nostro-cafe", TAKEAWAY, { channel: "takeaway", items: [kopiOat, plainItem("Ice Americano", 20)] }, NOON)).grandTotal).toBeGreaterThan(0);
  });

  it("refuses an order without the name or phone the store requires, and saves nothing (#164)", async () => {
    const quote = await quoteGuestOrder(db, "nostro-cafe", TAKEAWAY, { channel: "takeaway", items: [plainItem("Ice Americano")] }, NOON);
    const input = { channel: "takeaway", items: [plainItem("Ice Americano")], expectedGrandTotal: quote.grandTotal };
    const place = (extra: Record<string, unknown>) => {
      const parsed = parseGuestOrderInput({ ...input, idempotencyKey: randomUUID(), ...extra });
      return { key: parsed.idempotencyKey, run: placeGuestOrder(db, "nostro-cafe", TAKEAWAY, parsed, NOON) };
    };
    const savedFor = async (key: string) => db.selectFrom("orders").select("id").where("idempotency_key", "=", key).execute();
    await db.updateTable("merchant_settings").set({ require_name: true, require_phone: true }).where("merchant_id", "=", MERCHANT).execute();
    try {
      const noName = place({ customerPhone: "0812 3456 7890" });
      expect(await errorOf(noName.run)).toMatchObject({ code: "invalid_input", details: { field: "customerName" } });
      expect(await savedFor(noName.key)).toHaveLength(0);
      // Spaces are no name.
      const blankName = place({ customerName: "   ", customerPhone: "0812 3456 7890" });
      expect(await errorOf(blankName.run)).toMatchObject({ code: "invalid_input", details: { field: "customerName" } });
      const noPhone = place({ customerName: "Sari" });
      expect(await errorOf(noPhone.run)).toMatchObject({ code: "invalid_input", details: { field: "customerPhone" } });
      expect(await savedFor(noPhone.key)).toHaveLength(0);
      const both = place({ customerName: "Sari", customerPhone: "0812 3456 7890" });
      const placed = await both.run;
      expect(placed.created).toBe(true);

      // The cashier cancels it: the guest's page says the store cancelled it, and why, not that a payment failed.
      expect(guestStatusView((await getGuestOrder(db, MERCHANT, placed.order.id))!)).toBe("order");
      await db
        .updateTable("orders")
        .set({ status: "cancelled", cancelled_at: NOON, cancel_reason: "Tamu tidak jadi", payment_status: "unpaid" })
        .where("id", "=", placed.order.id)
        .execute();
      const cancelled = (await getGuestOrder(db, MERCHANT, placed.order.id))!;
      expect(cancelled.cancellation).toEqual({ by: "store", reason: "Tamu tidak jadi" });
      expect(guestStatusView(cancelled)).toBe("cancelled");
      // One whose online payment ran out still reads as an ended payment.
      await db.updateTable("orders").set({ cancel_reason: "payment_failed" }).where("id", "=", placed.order.id).execute();
      const ended = (await getGuestOrder(db, MERCHANT, placed.order.id))!;
      expect(ended.cancellation).toEqual({ by: "payment", reason: null });
      expect(guestStatusView(ended)).toBe("ended");

      // The store's own setting wins over the merchant's: this store asks only for a name.
      await db
        .insertInto("store_settings")
        .values({ store_id: STORE, require_phone: false })
        .onConflict((oc) => oc.column("store_id").doUpdateSet({ require_phone: false }))
        .execute();
      expect((await place({ customerName: "Bayu" }).run).created).toBe(true);

      // A guest at a table is never asked, whatever the store set.
      await db.updateTable("store_settings").set({ require_phone: null }).where("store_id", "=", STORE).execute();
      const dineIn = await db.selectFrom("store_channels").select("payment_timing").where("store_id", "=", STORE).where("channel", "=", "dine_in").executeTakeFirstOrThrow();
      await setChannel("dine_in", { payment_timing: "pay_at_counter" });
      const tableQuote = await quoteGuestOrder(db, "nostro-cafe", TABLE_1, { channel: "dine_in", items: [plainItem("Ice Americano")] }, NOON);
      const atTable = parseGuestOrderInput({ idempotencyKey: randomUUID(), channel: "dine_in", items: [plainItem("Ice Americano")], expectedGrandTotal: tableQuote.grandTotal });
      expect((await placeGuestOrder(db, "nostro-cafe", TABLE_1, atTable, NOON)).created).toBe(true);
      await setChannel("dine_in", { payment_timing: dineIn.payment_timing ?? undefined });
    } finally {
      await db.updateTable("store_settings").set({ require_phone: null }).where("store_id", "=", STORE).execute();
      await db.updateTable("merchant_settings").set({ require_name: false, require_phone: false }).where("merchant_id", "=", MERCHANT).execute();
    }
  });

  describe("order forms and order modes (ADR-038)", () => {
    // RSPI Bintaro's room service as ESB's "Room Service Nostro Cafe" asks it: a room, a bed, and a wing.
    const roomFields = [
      { id: "room", label: "Nomor kamar", labelEn: "Room number", type: "number", required: true },
      { id: "bed", label: "Nomor bed", labelEn: "Bed number", type: "text", required: false },
      { id: "wing", label: "Gedung", type: "choice", required: true, options: [{ id: "a", label: "Gedung A" }, { id: "b", label: "Gedung B" }] },
    ];
    let templateId: string;
    let modeId: string;
    let otherModeId: string;
    const modeEntry = (id: string, storeCode = "TBT") => ({ kind: "mode", storeCode, modeId: id }) as const;
    const withAnswers = (items: GuestItemInput[], total: number, formAnswers: unknown, channel: "dine_in" | "takeaway" = "takeaway") =>
      parseGuestOrderInput({ idempotencyKey: randomUUID(), channel, items, expectedGrandTotal: total, formAnswers });
    const ordersCount = async () =>
      Number((await db.selectFrom("orders").select((eb) => eb.fn.countAll<string>().as("n")).executeTakeFirstOrThrow()).n);

    beforeAll(async () => {
      templateId = (
        await db.insertInto("form_templates").values({ merchant_id: MERCHANT, name: "Room Service", fields: JSON.stringify(roomFields) }).returning("id").executeTakeFirstOrThrow()
      ).id;
      modeId = (
        await db
          .insertInto("store_order_modes")
          .values({ merchant_id: MERCHANT, store_id: STORE, name: "Room Service", base_channel: "takeaway", form_template_id: templateId })
          .returning("id")
          .executeTakeFirstOrThrow()
      ).id;
      // Another merchant with its own room-service mode, to try its id on Nostro's link.
      const other = await db.insertInto("merchants").values({ name: "Kopi Lain", slug: "kopi-lain" }).returning("id").executeTakeFirstOrThrow();
      await db.insertInto("merchant_settings").values({ merchant_id: other.id }).execute();
      const otherStore = await db.insertInto("stores").values({ merchant_id: other.id, code: "TBT", name: "Kopi Lain Tebet" }).returning("id").executeTakeFirstOrThrow();
      await db.insertInto("store_channels").values({ store_id: otherStore.id, channel: "takeaway", payment_timing: "pay_at_counter" }).execute();
      const otherTemplate = await db
        .insertInto("form_templates")
        .values({ merchant_id: other.id, name: "Kamar", fields: JSON.stringify(roomFields.slice(0, 1)) })
        .returning("id")
        .executeTakeFirstOrThrow();
      otherModeId = (
        await db
          .insertInto("store_order_modes")
          .values({ merchant_id: other.id, store_id: otherStore.id, name: "Kamar", base_channel: "takeaway", form_template_id: otherTemplate.id })
          .returning("id")
          .executeTakeFirstOrThrow()
      ).id;
    });

    beforeEach(async () => {
      await db.updateTable("store_order_modes").set({ is_enabled: true }).where("id", "=", modeId).execute();
      await db.updateTable("form_templates").set({ fields: JSON.stringify(roomFields) }).where("id", "=", templateId).execute();
    });

    it("saves the room-service answers on the order as label and value, on the mode's base channel", async () => {
      const items = [plainItem("Ice Americano")];
      const quote = await quoteGuestOrder(db, "nostro-cafe", modeEntry(modeId), { channel: "takeaway", items }, NOON);
      const { order: placed } = await placeGuestOrder(db, "nostro-cafe", modeEntry(modeId), withAnswers(items, quote.grandTotal, { room: " 1205 ", bed: "B", wing: "b" }), NOON);
      expect(placed).toMatchObject({ status: "placed", channel: "takeaway" });

      const row = await db.selectFrom("orders").select(["channel", "order_mode_id", "order_mode_name", "form_answers"]).where("id", "=", placed.id).executeTakeFirstOrThrow();
      expect(row).toEqual({
        channel: "takeaway",
        order_mode_id: modeId,
        order_mode_name: "Room Service",
        form_answers: [
          { fieldId: "room", label: "Nomor kamar", value: "1205" },
          { fieldId: "bed", label: "Nomor bed", value: "B" },
          { fieldId: "wing", label: "Gedung", value: "Gedung B" },
        ],
      });

      // Renaming a question later does not rewrite the order, and deleting the mode keeps its name on it.
      await db
        .updateTable("form_templates")
        .set({ fields: JSON.stringify([{ ...roomFields[0], label: "Kamar pasien" }, ...roomFields.slice(1)]) })
        .where("id", "=", templateId)
        .execute();
      const after = await db.selectFrom("orders").select(["form_answers"]).where("id", "=", placed.id).executeTakeFirstOrThrow();
      expect(after.form_answers).toEqual(row.form_answers);

      // The kitchen ticket, once paid (#442), names the mode and carries the answers; Counter's order detail shows them.
      await paidAtCounter(placed.id);
      const answers = [{ label: "Nomor kamar", value: "1205" }, { label: "Nomor bed", value: "B" }, { label: "Gedung", value: "Gedung B" }];
      const ticket = await db.selectFrom("print_jobs").select("document").where("order_id", "=", placed.id).executeTakeFirstOrThrow();
      expect(ticket.document).toMatchObject({ modeName: "Room Service", formAnswers: answers });
      const { getOrder } = await import("@/server/counter/orders");
      expect(await getOrder(db, STORE, placed.id)).toMatchObject({ channel: "takeaway", modeName: "Room Service", formAnswers: answers });

      // Deleting the mode clears the link to it, but the order keeps the mode's name.
      await db.deleteFrom("store_order_modes").where("id", "=", modeId).execute();
      expect(await db.selectFrom("orders").select(["order_mode_id", "order_mode_name"]).where("id", "=", placed.id).executeTakeFirstOrThrow()).toEqual({
        order_mode_id: null,
        order_mode_name: "Room Service",
      });
      // The tests after this one use the mode again.
      modeId = (
        await db
          .insertInto("store_order_modes")
          .values({ merchant_id: MERCHANT, store_id: STORE, name: "Room Service", base_channel: "takeaway", form_template_id: templateId })
          .returning("id")
          .executeTakeFirstOrThrow()
      ).id;
    });

    it("refuses a cart filled under another order mode or none, and saves nothing (#487)", async () => {
      const items = [plainItem("Ice Americano")];
      const answers = { room: "1205", wing: "a" };
      const quote = await quoteGuestOrder(db, "nostro-cafe", modeEntry(modeId), { channel: "takeaway", items, modeId }, NOON);
      expect(quote.grandTotal).toBeGreaterThan(0);
      // The cookie points at the mode while the tab holds a cart filled under no mode or another one.
      for (const cartMode of [null, randomUUID()]) {
        expect((await errorOf(quoteGuestOrder(db, "nostro-cafe", modeEntry(modeId), { channel: "takeaway", items, modeId: cartMode }, NOON)))?.code).toBe("mode_changed");
      }
      // A mode's cart sent after the cookie fell back to the plain takeaway link.
      expect((await errorOf(quoteGuestOrder(db, "nostro-cafe", TAKEAWAY, { channel: "takeaway", items, modeId }, NOON)))?.code).toBe("mode_changed");
      const before = await ordersCount();
      const input = { ...withAnswers(items, quote.grandTotal, answers), modeId: randomUUID() };
      expect((await errorOf(placeGuestOrder(db, "nostro-cafe", modeEntry(modeId), input, NOON)))?.code).toBe("mode_changed");
      expect(await ordersCount()).toBe(before);
      // The same cart sent under its own mode goes through.
      const { order: placed } = await placeGuestOrder(db, "nostro-cafe", modeEntry(modeId), { ...withAnswers(items, quote.grandTotal, answers), modeId }, NOON);
      expect((await db.selectFrom("orders").select("order_mode_id").where("id", "=", placed.id).executeTakeFirstOrThrow()).order_mode_id).toBe(modeId);
    });

    it("refuses the order when the attached form cannot be read, instead of skipping its questions (fail closed)", async () => {
      const items = [plainItem("Ice Americano")];
      const quote = await quoteGuestOrder(db, "nostro-cafe", modeEntry(modeId), { channel: "takeaway", items }, NOON);
      const before = await ordersCount();
      const logged = vi.spyOn(console, "error").mockImplementation(() => undefined);
      try {
        // An empty list of questions cannot be stored at all.
        await expect(db.updateTable("form_templates").set({ fields: JSON.stringify([]) }).where("id", "=", templateId).execute()).rejects.toMatchObject({
          code: "23514",
        });
        // Forced past the CHECK (as a hand edit or a bad restore could), an empty form still does not let the order through.
        await sql`ALTER TABLE form_templates DROP CONSTRAINT form_templates_fields_check`.execute(db);
        try {
          await db.updateTable("form_templates").set({ fields: JSON.stringify([]) }).where("id", "=", templateId).execute();
          const forced = await errorOf(placeGuestOrder(db, "nostro-cafe", modeEntry(modeId), withAnswers(items, quote.grandTotal, {}), NOON));
          expect(forced).toMatchObject({ code: "form_unavailable", status: 503 });
        } finally {
          await db.updateTable("form_templates").set({ fields: JSON.stringify(roomFields) }).where("id", "=", templateId).execute();
          await sql`ALTER TABLE form_templates ADD CONSTRAINT form_templates_fields_check CHECK (jsonb_typeof(fields) = 'array' AND jsonb_array_length(fields) > 0)`.execute(db);
        }
        // Stored fields that no longer pass the rules: refused the same way, even with the room filled in.
        await db
          .updateTable("form_templates")
          .set({ fields: JSON.stringify([{ id: "room", label: "Nomor kamar", type: "phone", required: true }]) })
          .where("id", "=", templateId)
          .execute();
        const error = await errorOf(placeGuestOrder(db, "nostro-cafe", modeEntry(modeId), withAnswers(items, quote.grandTotal, { room: "1205" }), NOON));
        expect(error).toMatchObject({ code: "form_unavailable", status: 503 });
        expect(await ordersCount()).toBe(before);
        expect(logged).toHaveBeenCalledWith(expect.stringContaining(`order form ${templateId} cannot be read`));
        // The guest page still opens; it shows no questions, and placing is what refuses.
        const { loadOrderPage } = await import("@/server/order/menu");
        const page = await loadOrderPage(db, "nostro-cafe", modeEntry(modeId));
        expect(page?.tenant.forms).toEqual({});
      } finally {
        logged.mockRestore();
      }
    });

    it("refuses missing, wrongly typed, unknown-choice and too-long answers, and saves nothing", async () => {
      const items = [plainItem("Ice Americano")];
      const quote = await quoteGuestOrder(db, "nostro-cafe", modeEntry(modeId), { channel: "takeaway", items }, NOON);
      const before = await ordersCount();
      const cases: [unknown, string][] = [
        [{ wing: "a" }, "room"],
        [{}, "room"],
        [{ room: "dua belas", wing: "a" }, "room"],
        [{ room: "12", wing: "c" }, "wing"],
        [{ room: "12", wing: "a", bed: "x".repeat(81) }, "bed"],
      ];
      for (const [answers, fieldId] of cases) {
        const error = await errorOf(placeGuestOrder(db, "nostro-cafe", modeEntry(modeId), withAnswers(items, quote.grandTotal, answers), NOON));
        expect(error).toMatchObject({ code: "invalid_form", status: 422, details: { fieldId } });
      }
      expect(await ordersCount()).toBe(before);
      // Not an object of text: refused while reading the request.
      expect(() => withAnswers(items, quote.grandTotal, ["1205"])).toThrow(expect.objectContaining({ code: "invalid_input", details: { field: "formAnswers" } }));
    });

    it("refuses a mode link that was switched off or belongs to another merchant, instead of ordering without the room", async () => {
      const items = [plainItem("Ice Americano")];
      const quote = await quoteGuestOrder(db, "nostro-cafe", TAKEAWAY, { channel: "takeaway", items }, NOON);
      const answers = { room: "1205", wing: "a" };
      await db.updateTable("store_order_modes").set({ is_enabled: false }).where("id", "=", modeId).execute();
      expect((await errorOf(placeGuestOrder(db, "nostro-cafe", modeEntry(modeId), withAnswers(items, quote.grandTotal, answers), NOON))).code).toBe("mode_unavailable");
      expect((await errorOf(placeGuestOrder(db, "nostro-cafe", modeEntry(otherModeId), withAnswers(items, quote.grandTotal, answers), NOON))).code).toBe("mode_unavailable");
      // Nostro's mode id on the other merchant's link (same store code) is not theirs either.
      expect((await errorOf(placeGuestOrder(db, "kopi-lain", modeEntry(modeId), withAnswers(items, quote.grandTotal, answers), NOON))).code).toBe("mode_unavailable");
    });

    it("asks a channel's own form on a table QR, and nothing on a channel without one", async () => {
      const items = [plainItem("Ice Americano")];
      const cart = { channel: "dine_in" as const, items };
      const quote = await quoteGuestOrder(db, "nostro-cafe", TABLE_1, cart, NOON);
      await setChannel("dine_in", { payment_timing: "pay_at_counter" });
      await db.updateTable("store_channels").set({ form_template_id: templateId }).where("store_id", "=", STORE).where("channel", "=", "dine_in").execute();
      try {
        const missing = await errorOf(placeGuestOrder(db, "nostro-cafe", TABLE_1, withAnswers(items, quote.grandTotal, {}, "dine_in"), NOON));
        expect(missing.code).toBe("invalid_form");
        const { order: placed } = await placeGuestOrder(db, "nostro-cafe", TABLE_1, withAnswers(items, quote.grandTotal, { room: "7", wing: "a" }, "dine_in"), NOON);
        const row = await db.selectFrom("orders").select(["order_mode_id", "order_mode_name", "form_answers"]).where("id", "=", placed.id).executeTakeFirstOrThrow();
        expect(row).toEqual({ order_mode_id: null, order_mode_name: null, form_answers: [{ fieldId: "room", label: "Nomor kamar", value: "7" }, { fieldId: "wing", label: "Gedung", value: "Gedung A" }] });
      } finally {
        await db.updateTable("store_channels").set({ form_template_id: null }).where("store_id", "=", STORE).execute();
      }
      // Takeaway has no form: answers sent anyway are ignored and nothing is stored.
      const { order: plain } = await placeGuestOrder(db, "nostro-cafe", TAKEAWAY, withAnswers(items, (await quoteGuestOrder(db, "nostro-cafe", TAKEAWAY, { channel: "takeaway", items }, NOON)).grandTotal, { room: "9" }), NOON);
      expect((await db.selectFrom("orders").select("form_answers").where("id", "=", plain.id).executeTakeFirstOrThrow()).form_answers).toBeNull();
    });


  // Issue #488 / #70: Guest status - pending refund on a table bill's QRIS is shown
  describe("Issue #488 / #70: table bill pending refunds on guest order page", () => {
    beforeEach(async () => {
      // Clean up any leftover test data
      await db.deleteFrom("refunds").execute();
      await db.deleteFrom("payments").execute();
    });

    it("shows a pending refund on the guest's order page when a table bill QRIS is paid after bill close", async () => {
      await setChannel("dine_in", { payment_timing: "open_bill" });
      const cart = { channel: "dine_in" as const, items: [plainItem("Ice Americano")] };
      const quote = await quoteGuestOrder(db, "nostro-cafe", TABLE_1, cart, NOON);
      expect(quote.payment).toBe("bill");

      const { order: placed } = await placeGuestOrder(db, "nostro-cafe", TABLE_1, order(cart.items, quote.grandTotal, { channel: "dine_in" }), NOON);
      expect(placed.paymentStatus).toBe("on_bill");

      const orderRow = await db.selectFrom("orders").select(["id", "table_session_id", "grand_total"]).where("id", "=", placed.id).executeTakeFirstOrThrow();
      const sessionId = orderRow.table_session_id!;
      const grandTotal = Number(orderRow.grand_total);

      // Request bill for the table session
      await db.updateTable("table_sessions").set({ status: "bill_requested" }).where("id", "=", sessionId).execute();

      // Create a QRIS payment for the table session (like counter does)
      const paymentId = randomUUID();
      await db.insertInto("payments").values({
        id: paymentId,
        table_session_id: sessionId,
        merchant_payment_method_id: (await db.selectFrom("merchant_payment_methods").select("id").where("merchant_id", "=", MERCHANT).where("payment_method_code", "=", "qris").executeTakeFirstOrThrow()).id,
        amount: grandTotal,
        status: "pending",
        idempotency_key: `counter:${paymentId}`,
        device_id: null,
        device_created_at: null,
        shift_id: null,
        received_by: null,
        created_at: NOON,
        
        synced_at: NOON,
      }).execute();

      // Simulate the gateway sending settlement for a QRIS that was paid after bill was closed
      // This triggers flagRefund with table_session_id set and order_id null
      await db.insertInto("refunds").values({
        order_id: null,
        table_session_id: sessionId,
        payment_id: paymentId,
        amount: grandTotal,
        reason: "QRIS di kasir dibayar setelah tagihannya ditutup atau dibatalkan; kembalikan ke tamu.",
        status: "pending",
        created_at: NOON,
      }).execute();

      // Fetch the guest's order - this should show the pending refund
      const guestOrder = await getGuestOrder(db, MERCHANT, placed.id);
      expect(guestOrder).not.toBeNull();
      expect(guestOrder!.refundPending).toBe(grandTotal);
    });

    it("shows a pending refund on the guest's order page when a table bill QRIS is paid after code expiry", async () => {
      await setChannel("dine_in", { payment_timing: "open_bill" });
      const cart = { channel: "dine_in" as const, items: [plainItem("Ice Americano")] };
      const quote = await quoteGuestOrder(db, "nostro-cafe", TABLE_1, cart, NOON);
      expect(quote.payment).toBe("bill");

      const { order: placed } = await placeGuestOrder(db, "nostro-cafe", TABLE_1, order(cart.items, quote.grandTotal, { channel: "dine_in" }), NOON);

      const orderRow = await db.selectFrom("orders").select(["id", "table_session_id", "grand_total"]).where("id", "=", placed.id).executeTakeFirstOrThrow();
      const sessionId = orderRow.table_session_id!;
      const grandTotal = Number(orderRow.grand_total);

      // Create a QRIS payment for the table session
      const paymentId = randomUUID();
      await db.insertInto("payments").values({
        id: paymentId,
        table_session_id: sessionId,
        merchant_payment_method_id: (await db.selectFrom("merchant_payment_methods").select("id").where("merchant_id", "=", MERCHANT).where("payment_method_code", "=", "qris").executeTakeFirstOrThrow()).id,
        amount: grandTotal,
        status: "pending",
        idempotency_key: `counter:${paymentId}`,
        device_id: null,
        device_created_at: null,
        shift_id: null,
        received_by: null,
        created_at: NOON,
        
        synced_at: NOON,
      }).execute();

      // Simulate the gateway sending settlement for a QRIS that was paid after code expired
      await db.insertInto("refunds").values({
        order_id: null,
        table_session_id: sessionId,
        payment_id: paymentId,
        amount: grandTotal,
        reason: "QRIS di kasir dibayar setelah kodenya dibatalkan atau kedaluwarsa; kembalikan ke tamu.",
        status: "pending",
        created_at: NOON,
      }).execute();

      // Fetch the guest's order - this should show the pending refund
      const guestOrder = await getGuestOrder(db, MERCHANT, placed.id);
      expect(guestOrder).not.toBeNull();
      expect(guestOrder!.refundPending).toBe(grandTotal);
    });
  });

  });
});
