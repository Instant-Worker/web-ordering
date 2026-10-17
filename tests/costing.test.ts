import { readFile } from "node:fs/promises";
import path from "node:path";
import { Kysely, PostgresDialect } from "kysely";
import { Client, Pool } from "pg";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { migrate } from "@/server/db/migrations";
import type { DB } from "@/server/db/types";

vi.mock("server-only", () => ({}));

const { returnOrderIngredients, takeOrderIngredients } = await import("@/server/costing/deduction");
const { dishFoodCosts, foodCostItems, foodCostSummary } = await import("@/server/costing/report");
const { costOf } = await import("@/lib/costing/quantity");
const { archiveIngredient } = await import("@/server/costing/ingredients");

/*
 * Ingredient stock and food cost against PostgreSQL (ADR-051): an order takes its recipes' ingredients
 * once, gives them back once, and the period report adds up what was taken.
 *
 * Runs only with a disposable database: TEST_DATABASE_URL=postgres://... npm test
 */
const testDatabaseUrl = process.env.TEST_DATABASE_URL;

const MERCHANT = "4e0d0000-0000-4000-8000-000000000001";
const TEBET = "4e0d0000-0000-4000-8000-000000000101";
const DAY = "2026-10-17";
const scope = { merchantId: MERCHANT, storeIds: null };
const period = { storeId: null, from: DAY, to: DAY, channel: null };

describe.skipIf(!testDatabaseUrl)("ingredient deduction and food cost against PostgreSQL (migration 0041)", () => {
  let db: Kysely<DB>;
  let other: { merchant: string; store: string; dish: string; ingredient: string };
  let kemang = "";
  let latte = "";
  let shot = "";
  let croissant = "";
  let coffee = "";
  let milk = "";
  let orderNo = 0;

  const onHand = async (store: string, ingredient: string) =>
    Number(
      (await db.selectFrom("ingredient_stock").select("qty_on_hand_milli").where("store_id", "=", store).where("ingredient_id", "=", ingredient).executeTakeFirst())
        ?.qty_on_hand_milli ?? 0,
    );
  const movementsOf = (orderId: string) =>
    db.selectFrom("ingredient_movements").selectAll().where("order_id", "=", orderId).orderBy("created_at").orderBy("type").execute();

  /** A paid-looking order: a latte (with an extra shot when asked) and a croissant, which has no recipe. */
  async function order(input: { store?: string; qty?: number; shot?: boolean; status?: string } = {}) {
    const store = input.store ?? TEBET;
    const qty = input.qty ?? 1;
    const row = await db
      .insertInto("orders")
      .values({
        merchant_id: MERCHANT,
        store_id: store,
        channel: "takeaway",
        order_no: `T-${++orderNo}`,
        business_date: DAY,
        rounding_mode: "none",
        status: input.status ?? "placed",
        payment_status: "paid",
      })
      .returning("id")
      .executeTakeFirstOrThrow();
    const [top] = await db
      .insertInto("order_items")
      .values({ order_id: row.id, dish_id: latte, name_snapshot: "Cafe Latte", unit_price: 30_000, qty, line_total: 30_000 * qty })
      .returning("id")
      .execute();
    const items = [top.id];
    if (input.shot) {
      const option = await db.selectFrom("customization_options").select("id").where("child_dish_id", "=", shot).executeTakeFirstOrThrow();
      const child = await db
        .insertInto("order_items")
        .values({
          order_id: row.id,
          parent_order_item_id: top.id,
          customization_option_id: option.id,
          depth: 1,
          dish_id: shot,
          name_snapshot: "Extra shot",
          unit_price: 8_000,
          qty,
          line_total: 8_000 * qty,
        })
        .returning("id")
        .executeTakeFirstOrThrow();
      items.push(child.id);
    }
    const bread = await db
      .insertInto("order_items")
      .values({ order_id: row.id, dish_id: croissant, name_snapshot: "Butter Croissant", unit_price: 25_000, qty: 1, line_total: 25_000 })
      .returning("id")
      .executeTakeFirstOrThrow();
    items.push(bread.id);
    return { id: row.id, items };
  }

  beforeAll(async () => {
    const client = new Client({ connectionString: testDatabaseUrl });
    await client.connect();
    await client.query("DROP SCHEMA public CASCADE; CREATE SCHEMA public;");
    await migrate(client, path.join(process.cwd(), "db/migrations"));
    await client.query(await readFile(path.join(process.cwd(), "db/seeds/dev_nostro.sql"), "utf8"));
    await client.end();
    db = new Kysely<DB>({ dialect: new PostgresDialect({ pool: new Pool({ connectionString: testDatabaseUrl }) }) });

    kemang = (await db.insertInto("stores").values({ merchant_id: MERCHANT, code: "KMG", name: "Nostro Cafe Kemang" }).returning("id").executeTakeFirstOrThrow()).id;
    const dish = (name: string, basePrice: number, kind = "item") =>
      db.insertInto("dishes").values({ merchant_id: MERCHANT, name, base_price: basePrice, kind }).returning("id").executeTakeFirstOrThrow();
    latte = (await dish("Hot Cafe Latte Reguler", 30_000)).id;
    shot = (await dish("Additional Shot (Espresso)", 0, "modifier")).id;
    croissant = (await dish("Butter Croissant", 25_000)).id;
    const group = await db.insertInto("customization_groups").values({ merchant_id: MERCHANT, parent_dish_id: latte, name: "Tambahan", min_select: 0, max_select: 1 }).returning("id").executeTakeFirstOrThrow();
    await db.insertInto("customization_options").values({ merchant_id: MERCHANT, group_id: group.id, child_dish_id: shot, price_delta: 8_000 }).execute();

    const ingredient = (merchant: string, name: string, unit: string, packCost: number, packQty: number) =>
      db.insertInto("ingredients").values({ merchant_id: merchant, name, unit, pack_cost: packCost, pack_qty_milli: packQty }).returning("id").executeTakeFirstOrThrow();
    // Rp250.000 per 1.000 g of beans, Rp21.000 per litre of milk.
    coffee = (await ingredient(MERCHANT, "Biji kopi", "g", 250_000, 1_000_000)).id;
    milk = (await ingredient(MERCHANT, "Susu segar", "ml", 21_000, 1_000_000)).id;
    await db
      .insertInto("recipe_lines")
      .values([
        { merchant_id: MERCHANT, dish_id: latte, ingredient_id: coffee, qty_milli: 18_000 },
        { merchant_id: MERCHANT, dish_id: latte, ingredient_id: milk, qty_milli: 180_000 },
        { merchant_id: MERCHANT, dish_id: shot, ingredient_id: coffee, qty_milli: 18_000 },
      ])
      .execute();
    await db
      .insertInto("ingredient_movements")
      .values([
        { merchant_id: MERCHANT, store_id: TEBET, ingredient_id: coffee, type: "stock_in", qty_milli: 1_000_000, value: 250_000 },
        { merchant_id: MERCHANT, store_id: TEBET, ingredient_id: milk, type: "stock_in", qty_milli: 5_000_000, value: 105_000 },
      ])
      .execute();

    const b = await db.insertInto("merchants").values({ name: "Kafe Lain", slug: "kafe-lain" }).returning("id").executeTakeFirstOrThrow();
    const bStore = await db.insertInto("stores").values({ merchant_id: b.id, code: "X", name: "Toko Lain" }).returning("id").executeTakeFirstOrThrow();
    const bDish = await db.insertInto("dishes").values({ merchant_id: b.id, name: "Teh", base_price: 10_000 }).returning("id").executeTakeFirstOrThrow();
    const bIngredient = await ingredient(b.id, "Teh celup", "pcs", 20_000, 25_000);
    other = { merchant: b.id, store: bStore.id, dish: bDish.id, ingredient: bIngredient.id };
  });

  afterAll(async () => {
    await db?.destroy();
  });

  it("costs a dish from its recipe in whole rupiah, and has no cost for a dish without one", async () => {
    const costs = await dishFoodCosts(db, MERCHANT);
    // 18 g × Rp250 + 180 ml × Rp21 = 4.500 + 3.780.
    expect(costs.get(latte)).toMatchObject({ foodCost: 8_280, lines: 2 });
    expect(costs.get(shot)).toMatchObject({ foodCost: 4_500, lines: 1 });
    expect(costs.has(croissant)).toBe(false);
    expect((await dishFoodCosts(db, other.merchant)).size).toBe(0);
    expect([...(await dishFoodCosts(db, MERCHANT, { dishIds: [latte] })).keys()]).toEqual([latte]);
  });

  it("refuses a recipe line, a movement or a stock balance that mixes two merchants", async () => {
    await expect(
      db.insertInto("recipe_lines").values({ merchant_id: MERCHANT, dish_id: latte, ingredient_id: other.ingredient, qty_milli: 1_000 }).execute(),
    ).rejects.toThrow(/foreign key/);
    await expect(
      db.insertInto("ingredient_movements").values({ merchant_id: MERCHANT, store_id: other.store, ingredient_id: coffee, type: "stock_in", qty_milli: 1_000, value: 0 }).execute(),
    ).rejects.toThrow(/foreign key/);
    await expect(
      db.insertInto("ingredient_movements").values({ merchant_id: MERCHANT, store_id: TEBET, ingredient_id: coffee, type: "sale", qty_milli: 1_000, value: 0 }).execute(),
    ).rejects.toThrow(/check constraint/);
    // A balance row pairs a store and an ingredient of one merchant, whichever merchant it names.
    for (const merchant of [MERCHANT, other.merchant]) {
      await expect(
        db.insertInto("ingredient_stock").values({ merchant_id: merchant, store_id: other.store, ingredient_id: coffee, qty_on_hand_milli: 1 }).execute(),
      ).rejects.toThrow(/foreign key/);
    }
    // The trigger fills the merchant from the movement.
    const balance = await db.selectFrom("ingredient_stock").select("merchant_id").where("store_id", "=", TEBET).where("ingredient_id", "=", coffee).executeTakeFirstOrThrow();
    expect(balance.merchant_id).toBe(MERCHANT);
  });

  it("takes each recipe ingredient once per order, with its customizations, valued when paid", async () => {
    const coffeeBefore = await onHand(TEBET, coffee);
    const milkBefore = await onHand(TEBET, milk);
    const paid = await order({ qty: 2, shot: true });

    await takeOrderIngredients(db, MERCHANT, paid.id);
    const taken = await movementsOf(paid.id);
    expect(taken.map((m) => [m.order_item_id, m.ingredient_id, m.type, m.qty_milli, m.value, m.store_id, m.merchant_id]).sort()).toEqual(
      [
        [paid.items[0], coffee, "sale", "-36000", "-9000", TEBET, MERCHANT],
        [paid.items[0], milk, "sale", "-360000", "-7560", TEBET, MERCHANT],
        [paid.items[1], coffee, "sale", "-36000", "-9000", TEBET, MERCHANT],
      ].sort(),
    );
    expect(await onHand(TEBET, coffee)).toBe(coffeeBefore - 72_000);
    expect(await onHand(TEBET, milk)).toBe(milkBefore - 360_000);

    // A repeated payment notification, or the counter settling the bill again, takes nothing more,
    // even after the recipe changed in between.
    const added = await db.insertInto("recipe_lines").values({ merchant_id: MERCHANT, dish_id: shot, ingredient_id: milk, qty_milli: 20_000 }).returning("id").executeTakeFirstOrThrow();
    await takeOrderIngredients(db, MERCHANT, paid.id);
    await takeOrderIngredients(db, MERCHANT, paid.id);
    expect(await movementsOf(paid.id)).toHaveLength(3);
    expect(await onHand(TEBET, milk)).toBe(milkBefore - 360_000);
    await db.deleteFrom("recipe_lines").where("id", "=", added.id).execute();

    // The index holds even if the per-order check were skipped.
    await expect(
      db
        .insertInto("ingredient_movements")
        .values({ merchant_id: MERCHANT, store_id: TEBET, ingredient_id: coffee, type: "sale", qty_milli: -18_000, value: -4_500, order_id: paid.id, order_item_id: paid.items[0] })
        .execute(),
    ).rejects.toThrow(/ingredient_movements_sale_once/);
  });

  it("takes nothing for another merchant's order id, or for items voided before payment", async () => {
    const paid = await order();
    await takeOrderIngredients(db, other.merchant, paid.id);
    expect(await movementsOf(paid.id)).toHaveLength(0);

    const owner = await db.selectFrom("roles").select("id").where("merchant_id", "=", MERCHANT).executeTakeFirstOrThrow();
    const user = await db.insertInto("users").values({ email: "kasir-costing@nostro.test", full_name: "Kasir" }).returning("id").executeTakeFirstOrThrow();
    const membership = await db.insertInto("memberships").values({ user_id: user.id, merchant_id: MERCHANT, role_id: owner.id, status: "active" }).returning("id").executeTakeFirstOrThrow();
    await db.updateTable("order_items").set({ voided_at: new Date(), voided_by: membership.id, void_reason: "Salah input" }).where("id", "=", paid.items[0]).execute();
    await takeOrderIngredients(db, MERCHANT, paid.id);
    expect(await movementsOf(paid.id)).toHaveLength(0);
    // Giving back an item that never took anything adds nothing.
    await returnOrderIngredients(db, MERCHANT, paid.id, [paid.items[0]], membership.id);
    expect(await movementsOf(paid.id)).toHaveLength(0);
  });

  it("gives back what a voided or cancelled item took, once, at the value it was taken at", async () => {
    const paid = await order({ shot: true });
    await takeOrderIngredients(db, MERCHANT, paid.id);
    const coffeeAfterSale = await onHand(TEBET, coffee);
    // Coffee got dearer after the sale; the return is valued at the sale's cost, not today's.
    await db.updateTable("ingredients").set({ pack_cost: 300_000 }).where("id", "=", coffee).execute();

    await returnOrderIngredients(db, MERCHANT, paid.id, paid.items);
    await returnOrderIngredients(db, MERCHANT, paid.id, paid.items);
    await returnOrderIngredients(db, other.merchant, paid.id, paid.items);
    const moves = await movementsOf(paid.id);
    const back = moves.filter((m) => m.type === "sale_void");
    expect(back.map((m) => [m.order_item_id, m.ingredient_id, m.qty_milli, m.value]).sort()).toEqual(
      [
        [paid.items[0], coffee, "18000", "4500"],
        [paid.items[0], milk, "180000", "3780"],
        [paid.items[1], coffee, "18000", "4500"],
      ].sort(),
    );
    expect(await onHand(TEBET, coffee)).toBe(coffeeAfterSale + 36_000);
    await db.updateTable("ingredients").set({ pack_cost: 250_000 }).where("id", "=", coffee).execute();
  });

  it("adds up a period's actual food cost per store, per dish and per item, and counts uncosted items apart", async () => {
    // A fresh day so the earlier orders do not mix in.
    const day = "2026-10-18";
    const atDay = { ...period, from: day, to: day };
    const tebetOrder = await order({ shot: true });
    const kemangOrder = await order({ store: kemang, qty: 2 });
    const unpaid = await order({ status: "pending_payment" });
    await db.updateTable("orders").set({ business_date: day }).where("id", "in", [tebetOrder.id, kemangOrder.id, unpaid.id]).execute();
    await takeOrderIngredients(db, MERCHANT, tebetOrder.id);
    await takeOrderIngredients(db, MERCHANT, kemangOrder.id);

    const summary = await foodCostSummary(db, scope, atDay);
    // Tebet: latte 8.280 + shot 4.500. Kemang: 2 lattes 16.560. Croissants have no recipe.
    expect(summary.total).toEqual({ foodCost: 29_340, costedItems: 2, uncostedItems: 2 });
    expect(summary.stores).toEqual([
      // Item sales and the costed part of them, for the recipe coverage of profit and loss (#151).
      { storeId: kemang, name: "Nostro Cafe Kemang", foodCost: 16_560, costedItems: 1, uncostedItems: 1, amount: 85_000, costedAmount: 60_000 },
      { storeId: TEBET, name: "Nostro Cafe Tebet", foodCost: 12_780, costedItems: 1, uncostedItems: 1, amount: 63_000, costedAmount: 38_000 },
    ]);
    expect(summary.dishes).toEqual([
      { dishId: latte, name: "Cafe Latte", qty: 3, amount: 98_000, foodCost: 29_340, uncostedQty: 0 },
      { dishId: croissant, name: "Butter Croissant", qty: 2, amount: 50_000, foodCost: 0, uncostedQty: 2 },
    ]);

    const tebetOnly = await foodCostSummary(db, { merchantId: MERCHANT, storeIds: [TEBET] }, atDay);
    expect(tebetOnly.total.foodCost).toBe(12_780);
    expect((await foodCostSummary(db, { merchantId: other.merchant, storeIds: null }, atDay)).total).toEqual({ foodCost: 0, costedItems: 0, uncostedItems: 0 });

    const items = await foodCostItems(db, scope, atDay, { limit: 10 });
    expect(items).toHaveLength(4);
    expect(items.find((i) => i.orderItemId === tebetOrder.items[0])).toMatchObject({ foodCost: 12_780, amount: 38_000, businessDate: day, storeId: TEBET });
    expect(items.find((i) => i.orderItemId === tebetOrder.items[2])).toMatchObject({ foodCost: null, dishId: croissant });
    expect(await foodCostItems(db, scope, atDay, { limit: 2, offset: 3 })).toHaveLength(1);

    // A cancelled order is no sale; its returned ingredients net its items to nothing anyway.
    await returnOrderIngredients(db, MERCHANT, kemangOrder.id, kemangOrder.items);
    await db.updateTable("orders").set({ status: "cancelled" }).where("id", "=", kemangOrder.id).execute();
    expect((await foodCostSummary(db, scope, atDay)).total).toEqual({ foodCost: 12_780, costedItems: 1, uncostedItems: 1 });
  });

  it("costs at a store's last purchase price when it has one, and the merchant's price otherwise", async () => {
    // Kemang bought beans dearer: Rp150.000 for 500 g, Rp300 per g. Tebet has no price of its own.
    const pricedAt = new Date("2026-08-01T10:00:00+07:00");
    await db
      .insertInto("ingredient_store_prices")
      .values({ merchant_id: MERCHANT, store_id: kemang, ingredient_id: coffee, pack_cost: 150_000, pack_qty_milli: 500_000, priced_at: pricedAt })
      .execute();
    await expect(
      db.insertInto("ingredient_store_prices").values({ merchant_id: MERCHANT, store_id: other.store, ingredient_id: coffee, pack_cost: 1, pack_qty_milli: 1 }).execute(),
    ).rejects.toThrow(/foreign key/);

    // 18 g × Rp300 + 180 ml × Rp21; the oldest price it uses is Kemang's beans.
    expect((await dishFoodCosts(db, MERCHANT, { storeId: kemang })).get(latte)).toEqual({ foodCost: 9_180, lines: 2, oldestPriceAt: pricedAt });
    expect((await dishFoodCosts(db, MERCHANT, { storeId: TEBET })).get(latte)).toMatchObject({ foodCost: 8_280 });

    const atKemang = await order({ store: kemang });
    const atTebet = await order();
    await takeOrderIngredients(db, MERCHANT, atKemang.id);
    await takeOrderIngredients(db, MERCHANT, atTebet.id);
    const beansValue = async (orderId: string) =>
      (await movementsOf(orderId)).filter((m) => m.ingredient_id === coffee).map((m) => m.value);
    expect(await beansValue(atKemang.id)).toEqual(["-5400"]);
    expect(await beansValue(atTebet.id)).toEqual(["-4500"]);
  });
  it("keeps a sale that went to the kitchen when its item is voided or cancelled, and gives back one that did not", async () => {
    const sent = await order({ shot: true });
    await takeOrderIngredients(db, MERCHANT, sent.id);
    // The latte went to the kitchen; its extra shot rides on it.
    await db.updateTable("order_items").set({ kitchen_printed_at: new Date() }).where("id", "=", sent.items[0]).execute();
    const before = await onHand(TEBET, coffee);
    await returnOrderIngredients(db, MERCHANT, sent.id, sent.items);
    const back = (await movementsOf(sent.id)).filter((m) => m.type === "sale_void");
    // Only the croissant's item was not sent, and it has no recipe: nothing comes back, the food was made.
    expect(back).toEqual([]);
    expect(await onHand(TEBET, coffee)).toBe(before);

    const waiting = await order();
    await takeOrderIngredients(db, MERCHANT, waiting.id);
    await returnOrderIngredients(db, MERCHANT, waiting.id, waiting.items);
    expect((await movementsOf(waiting.id)).filter((m) => m.type === "sale_void").map((m) => m.value).sort()).toEqual(["3780", "4500"]);
  });

  it("takes nothing for a scheduled order until its kitchen release is claimed", async () => {
    const later = await order();
    await db
      .updateTable("orders")
      .set({ scheduled_at: new Date("2026-10-07T02:00:00Z"), kitchen_release_at: new Date("2000-01-01T00:00:00Z") })
      .where("id", "=", later.id)
      .execute();
    // Even a release time already past waits for the release worker's claim.
    await takeOrderIngredients(db, MERCHANT, later.id);
    expect(await movementsOf(later.id)).toEqual([]);
    await db.updateTable("orders").set({ kitchen_released_at: new Date() }).where("id", "=", later.id).execute();
    await takeOrderIngredients(db, MERCHANT, later.id);
    expect((await movementsOf(later.id)).map((m) => m.type)).toEqual(["sale", "sale"]);
  });

  it("rounds a movement's value in SQL exactly as costOf does in TypeScript, halves included", async () => {
    const odd = (await db.insertInto("dishes").values({ merchant_id: MERCHANT, name: "Uji pembulatan", base_price: 1_000 }).returning("id").executeTakeFirstOrThrow()).id;
    const cases = [
      { packCost: 3, packQty: 2_000, qty: 1_000 }, // Rp1,5
      { packCost: 9, packQty: 2_000, qty: 1_000 }, // Rp4,5
      { packCost: 1, packQty: 3_000, qty: 1_000 }, // Rp0,33
      { packCost: 250_000, packQty: 1_000_000, qty: 18_002 }, // Rp4.500,5
      { packCost: 21_000, packQty: 1_000_000, qty: 7 }, // Rp0,147
    ];
    const ids: string[] = [];
    for (const [i, c] of cases.entries()) {
      const id = (
        await db.insertInto("ingredients").values({ merchant_id: MERCHANT, name: `Uji ${i}`, unit: "g", pack_cost: c.packCost, pack_qty_milli: c.packQty }).returning("id").executeTakeFirstOrThrow()
      ).id;
      ids.push(id);
      await db.insertInto("recipe_lines").values({ merchant_id: MERCHANT, dish_id: odd, ingredient_id: id, qty_milli: c.qty }).execute();
    }
    for (const qty of [1, 3]) {
      const row = await db
        .insertInto("orders")
        .values({ merchant_id: MERCHANT, store_id: TEBET, channel: "takeaway", order_no: `T-${++orderNo}`, business_date: DAY, rounding_mode: "none", status: "placed", payment_status: "paid" })
        .returning("id")
        .executeTakeFirstOrThrow();
      await db.insertInto("order_items").values({ order_id: row.id, dish_id: odd, name_snapshot: "Uji", unit_price: 1_000, qty, line_total: 1_000 * qty }).execute();
      await takeOrderIngredients(db, MERCHANT, row.id);
      const moves = await movementsOf(row.id);
      for (const [i, c] of cases.entries()) {
        expect(moves.find((m) => m.ingredient_id === ids[i])?.value).toBe(String(-costOf(c.qty * qty, c.packCost, c.packQty)));
      }
    }
  });
  it("keeps what orders in progress took when an ingredient is archived, and a later kitchen release takes the recipe as it is then", async () => {
    const actor = { merchantId: MERCHANT, membershipId: null };
    const syrup = (
      await db.insertInto("ingredients").values({ merchant_id: MERCHANT, name: "Sirup vanila", unit: "ml", pack_cost: 60_000, pack_qty_milli: 1_000_000 }).returning("id").executeTakeFirstOrThrow()
    ).id;
    await db.insertInto("recipe_lines").values({ merchant_id: MERCHANT, dish_id: latte, ingredient_id: syrup, qty_milli: 10_000 }).execute();

    // In the kitchen already: it took the syrup (10 ml at Rp60 per ml).
    const cooking = await order();
    await takeOrderIngredients(db, MERCHANT, cooking.id);
    // A pre-order not yet released to the kitchen.
    const later = await order();
    await db
      .updateTable("orders")
      .set({ scheduled_at: new Date("2026-10-18T02:00:00Z"), kitchen_release_at: new Date("2026-10-18T01:30:00Z") })
      .where("id", "=", later.id)
      .execute();
    await takeOrderIngredients(db, MERCHANT, later.id);

    await archiveIngredient(db, actor, syrup);
    const syrupMoves = async (orderId: string) =>
      (await movementsOf(orderId)).filter((m) => m.ingredient_id === syrup).map((m) => [m.type, m.qty_milli, m.value]);

    // What the cooking order took stands, and still counts in its food cost.
    expect(await syrupMoves(cooking.id)).toEqual([["sale", "-10000", "-600"]]);
    const [item] = (await foodCostItems(db, scope, period, { limit: 1000 })).filter((r) => r.orderItemId === cooking.items[0]);
    expect(item.foodCost).toBe(4_500 + 3_780 + 600);
    // Voiding it before the kitchen had it would still give the syrup back, at the value taken.
    await returnOrderIngredients(db, MERCHANT, cooking.id, [cooking.items[0]]);
    expect(await syrupMoves(cooking.id)).toEqual([
      ["sale", "-10000", "-600"],
      ["sale_void", "10000", "600"],
    ]);

    // Released after the archive: it takes the recipe as it is now, without the syrup.
    await db.updateTable("orders").set({ kitchen_released_at: new Date() }).where("id", "=", later.id).execute();
    await takeOrderIngredients(db, MERCHANT, later.id);
    expect(await syrupMoves(later.id)).toEqual([]);
    expect((await movementsOf(later.id)).map((m) => m.ingredient_id).sort()).toEqual([coffee, milk].sort());
  });
});
