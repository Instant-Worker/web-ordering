import path from "node:path";
import { Kysely, PostgresDialect } from "kysely";
import { Client, Pool } from "pg";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { migrate } from "@/server/db/migrations";
import type { DB } from "@/server/db/types";

vi.mock("server-only", () => ({}));

const { MenuError, createDish, deleteDish } = await import("@/server/menu/service");
const {
  archiveIngredient,
  costStore,
  createIngredient,
  getDishRecipe,
  getRecipes,
  ingredientState,
  listIngredientChoices,
  listIngredientMovements,
  listIngredients,
  negativeStockStores,
  recordIngredientStock,
  saveDishRecipe,
  setStorePrice,
  updateIngredient,
} = await import("@/server/costing/ingredients");
const { dishFoodCosts, dishSellingPrices } = await import("@/server/costing/report");
const { foodCostBadge } = await import("@/lib/costing/badge");
const { isPriceStale, priceJumps } = await import("@/lib/costing/quantity");

/*
 * Ingredients and recipes as Studio edits them (ADR-051), against PostgreSQL.
 * Runs only with a disposable database: TEST_DATABASE_URL=postgres://... npm test
 */
const testDatabaseUrl = process.env.TEST_DATABASE_URL;

const item = (name: string, basePrice: number) => ({ name, description: null, kind: "item" as const, basePrice, sku: null, plu: null, isActive: true });
const beans = { name: "Biji kopi", unit: "g" as const, packCost: 250_000, packQtyMilli: 1_000_000, lowStockMilli: 200_000 };

describe("ingredient states", () => {
  it("reads as out at zero and low at or under the warning", () => {
    expect(ingredientState(0, null)).toBe("out");
    expect(ingredientState(-500, 100)).toBe("negative");
    expect(ingredientState(100, 100)).toBe("low");
    expect(ingredientState(101, 100)).toBe("ok");
    expect(ingredientState(1, null)).toBe("ok");
  });
});

describe("price dates", () => {
  it("flags a price older than 30 days", () => {
    const now = Date.parse("2026-10-17T00:00:00Z");
    expect(isPriceStale(new Date("2026-09-17T00:00:00Z"), now)).toBe(false);
    expect(isPriceStale(new Date("2026-09-16T23:59:59Z"), now)).toBe(true);
  });
});

describe("price jumps", () => {
  const now = { packCost: 250_000, packQtyMilli: 1_000_000 };
  it("flags a unit price more than three times above or below the one in use", () => {
    // Rp250 per g now. Rp750 per g is exactly 3x: allowed. One rupiah more per kg is not.
    expect(priceJumps(now, { packCost: 750_000, packQtyMilli: 1_000_000 })).toBe(false);
    expect(priceJumps(now, { packCost: 750_001, packQtyMilli: 1_000_000 })).toBe(true);
    // Comparing per unit, not per pack: Rp250.000 for 100 g is 10x.
    expect(priceJumps(now, { packCost: 250_000, packQtyMilli: 100_000 })).toBe(true);
    expect(priceJumps(now, { packCost: 250_000, packQtyMilli: 3_000_000 })).toBe(false);
    expect(priceJumps(now, { packCost: 250_000, packQtyMilli: 3_000_001 })).toBe(true);
    // No price yet: nothing to compare with.
    expect(priceJumps({ packCost: 0, packQtyMilli: 1_000 }, { packCost: 1, packQtyMilli: 1_000 })).toBe(false);
  });
});

describe.skipIf(!testDatabaseUrl)("Studio ingredients and recipes against PostgreSQL", () => {
  let db: Kysely<DB>;
  let owner: { merchantId: string; membershipId: null };
  let other: { merchantId: string; membershipId: null };
  let tebet = "";
  let foreignStore = "";
  let latte = "";
  let foreignDish = "";

  beforeAll(async () => {
    const client = new Client({ connectionString: testDatabaseUrl });
    await client.connect();
    await client.query("DROP SCHEMA public CASCADE; CREATE SCHEMA public;");
    await migrate(client, path.join(process.cwd(), "db/migrations"));
    await client.end();
    db = new Kysely<DB>({ dialect: new PostgresDialect({ pool: new Pool({ connectionString: testDatabaseUrl }) }) });
    const [a, b] = await db.insertInto("merchants").values([{ name: "Cafe A", slug: "cafe-a" }, { name: "Cafe B", slug: "cafe-b" }]).returning("id").execute();
    owner = { merchantId: a.id, membershipId: null };
    other = { merchantId: b.id, membershipId: null };
    const stores = await db
      .insertInto("stores")
      .values([
        { merchant_id: a.id, code: "TBT", name: "Tebet" },
        { merchant_id: b.id, code: "X", name: "Toko B" },
      ])
      .returning("id")
      .execute();
    [tebet, foreignStore] = stores.map((s) => s.id);
    latte = await createDish(db, owner, item("Cafe Latte", 30_000), []);
    foreignDish = await createDish(db, other, item("Teh", 10_000), []);
  });

  afterAll(async () => {
    await db?.destroy();
  });

  it("adds ingredients per merchant with unique names and refuses bad input", async () => {
    const id = await createIngredient(db, owner, beans);
    await expect(createIngredient(db, owner, { ...beans, name: "  biji KOPI " })).rejects.toThrow(/sudah ada/);
    await expect(createIngredient(db, owner, { ...beans, name: " " })).rejects.toThrow(MenuError);
    // A merchant price of 0 is refused, as a branch's own price is (review of #185): while it is 0,
    // priceJumps cannot flag the jump and every dish using the ingredient costs Rp0 at every branch
    // that has no price of its own.
    await expect(createIngredient(db, owner, { ...beans, name: "Gula", packCost: 0 })).rejects.toThrow("Harga beli harus lebih dari 0.");
    await expect(createIngredient(db, owner, { ...beans, name: "Gula", packCost: -1 })).rejects.toThrow("Harga beli harus lebih dari 0.");
    await expect(createIngredient(db, owner, { ...beans, name: "Gula", packCost: 1.5 })).rejects.toThrow("Harga beli harus lebih dari 0.");
    // One validator for every purchase price (second review of #185): the pack size is held to it too.
    await expect(createIngredient(db, owner, { ...beans, name: "Gula", packQtyMilli: 0 })).rejects.toThrow("Isi jumlah per kemasan lebih dari 0.");
    await expect(createIngredient(db, owner, { ...beans, name: "Gula", packQtyMilli: 0.5 })).rejects.toThrow("Isi jumlah per kemasan lebih dari 0.");
    // Another merchant may use the same name.
    await createIngredient(db, other, beans);
    const list = await listIngredients(db, owner, tebet);
    expect(list).toEqual([expect.objectContaining({ id, name: "Biji kopi", unit: "g", packCost: 250_000, onHandMilli: 0, state: "out", usedIn: 0 })]);
    await expect(listIngredients(db, owner, foreignStore)).rejects.toThrow(MenuError);
    expect((await listIngredientChoices(db, other.merchantId, null)).map((i) => i.name)).toEqual(["Biji kopi"]);
  });

  it("records deliveries, waste and counts at a store, valued in whole rupiah", async () => {
    const [{ id }] = await listIngredients(db, owner, tebet);
    expect(await recordIngredientStock(db, owner, { storeId: tebet, ingredientId: id, action: "in", qtyMilli: 1_000_000, totalCost: 240_000 })).toBe(1_000_000);
    expect(await recordIngredientStock(db, owner, { storeId: tebet, ingredientId: id, action: "out", qtyMilli: 18_000, outReason: "waste" })).toBe(982_000);
    // A count that matches records nothing; one that does not records the difference.
    expect(await recordIngredientStock(db, owner, { storeId: tebet, ingredientId: id, action: "count", qtyMilli: 982_000 })).toBe(982_000);
    await expect(recordIngredientStock(db, owner, { storeId: tebet, ingredientId: id, action: "count", qtyMilli: 980_500 })).rejects.toThrow(/alasannya/);
    expect(await recordIngredientStock(db, owner, { storeId: tebet, ingredientId: id, action: "count", qtyMilli: 980_500, note: "Tumpah" })).toBe(980_500);
    await expect(recordIngredientStock(db, owner, { storeId: tebet, ingredientId: id, action: "out", qtyMilli: 1_000, outReason: "other" })).rejects.toThrow(/alasan/);
    await expect(recordIngredientStock(db, owner, { storeId: foreignStore, ingredientId: id, action: "in", qtyMilli: 1_000 })).rejects.toThrow(MenuError);
    await expect(recordIngredientStock(db, other, { storeId: tebet, ingredientId: id, action: "in", qtyMilli: 1_000 })).rejects.toThrow(MenuError);

    const history = await listIngredientMovements(db, owner, tebet);
    // After the delivery, Tebet's price is what it paid: Rp240 per g.
    expect(history.map((m) => [m.type, m.qtyMilli, m.value])).toEqual([
      ["opname", -1_500, -360],
      ["waste", -18_000, -4_320],
      ["stock_in", 1_000_000, 240_000],
    ]);
    expect((await listIngredients(db, owner, tebet))[0]).toMatchObject({ onHandMilli: 980_500, state: "ok", packCost: 250_000, price: { source: "store", packCost: 240_000 } });
  });

  it("saves a dish's recipe, costs it, and refuses another merchant's dish or ingredient", async () => {
    const [{ id: coffee }] = await listIngredients(db, owner, tebet);
    const milk = await createIngredient(db, owner, { name: "Susu", unit: "ml", packCost: 21_000, packQtyMilli: 1_000_000, lowStockMilli: null });
    const [foreign] = await listIngredientChoices(db, other.merchantId, null);

    await saveDishRecipe(db, owner, latte, [
      { ingredientId: milk, qtyMilli: 180_000 },
      { ingredientId: coffee, qtyMilli: 18_000 },
    ]);
    // Tebet bought its beans at Rp240.000 per 1.000 g (the delivery above), so its costs use that price.
    expect(await getDishRecipe(db, owner.merchantId, latte)).toEqual([
      expect.objectContaining({ ingredientId: milk, name: "Susu", unit: "ml", qtyMilli: 180_000, cost: 3_780, price: expect.objectContaining({ source: "merchant" }) }),
      expect.objectContaining({ ingredientId: coffee, name: "Biji kopi", unit: "g", qtyMilli: 18_000, cost: 4_500 }),
    ]);
    expect((await getDishRecipe(db, owner.merchantId, latte, tebet))[1]).toMatchObject({ cost: 4_320, price: { source: "store", packCost: 240_000, packQtyMilli: 1_000_000 } });
    expect((await dishFoodCosts(db, owner.merchantId)).get(latte)).toMatchObject({ foodCost: 8_280, lines: 2 });
    expect((await dishFoodCosts(db, owner.merchantId, { storeId: tebet })).get(latte)).toMatchObject({ foodCost: 8_100 });
    // An archived dish keeps its recipe lines, but it is off the menu, so it is not costed and cannot
    // turn the menu's badges on by itself (Codex review of #186).
    const retired = await createDish(db, owner, item("Kopi lama", 20_000), []);
    await saveDishRecipe(db, owner, retired, [{ ingredientId: coffee, qtyMilli: 18_000 }]);
    expect((await dishFoodCosts(db, owner.merchantId)).has(retired)).toBe(true);
    await deleteDish(db, owner, retired);
    expect((await db.selectFrom("recipe_lines").select("dish_id").where("dish_id", "=", retired).execute()).length).toBe(1);
    expect((await dishFoodCosts(db, owner.merchantId)).has(retired)).toBe(false);
    expect((await dishFoodCosts(db, owner.merchantId, { dishIds: [retired] })).size).toBe(0);

    // The menu badge divides Tebet's cost by Tebet's price for the latte, not the base price (review of
    // #186). Without a channel enabled, or without a store, the base price is the price.
    expect((await dishSellingPrices(db, owner.merchantId, tebet)).get(latte)?.price).toBe(30_000);
    await db.insertInto("store_channels").values([{ store_id: tebet, channel: "takeaway" }, { store_id: tebet, channel: "gofood" }]).execute();
    // Takeaway is enabled but has no price of its own: the base price, as the guest menu falls back.
    expect((await dishSellingPrices(db, owner.merchantId, tebet)).get(latte)?.price).toBe(30_000);
    await db
      .insertInto("store_dish_prices")
      .values([
        { store_id: tebet, dish_id: latte, channel: "takeaway", price: 38_000 },
        { store_id: tebet, dish_id: latte, channel: "gofood", price: 45_000 },
      ])
      .execute();
    const atTebet = await dishSellingPrices(db, owner.merchantId, tebet);
    expect(atTebet.get(latte)).toEqual({ price: 38_000, channel: "takeaway" });
    expect(atTebet.has(foreignDish)).toBe(false);
    expect((await dishSellingPrices(db, owner.merchantId, null)).get(latte)).toEqual({ price: 30_000, channel: null });
    expect([...(await dishSellingPrices(db, owner.merchantId, tebet, [latte])).keys()]).toEqual([latte]);
    // Dine in comes first once the store enables it.
    await db.insertInto("store_channels").values({ store_id: tebet, channel: "dine_in" }).execute();
    await db.insertInto("store_dish_prices").values({ store_id: tebet, dish_id: latte, channel: "dine_in", price: 36_000 }).execute();
    expect((await dishSellingPrices(db, owner.merchantId, tebet)).get(latte)?.price).toBe(36_000);
    // The channel is picked per dish from the ones where it is on sale (Codex review of #186): a latte
    // off the dine-in menu sells at its takeaway price, not the dine-in one.
    await db.updateTable("store_dish_prices").set({ is_available: false }).where("store_id", "=", tebet).where("dish_id", "=", latte).where("channel", "=", "dine_in").execute();
    expect((await dishSellingPrices(db, owner.merchantId, tebet)).get(latte)?.price).toBe(38_000);
    expect((await dishSellingPrices(db, owner.merchantId, tebet, [latte])).get(latte)?.price).toBe(38_000);
    // On sale nowhere: the first enabled channel's price, rather than no price at all.
    await db.updateTable("store_dish_prices").set({ is_available: false }).where("store_id", "=", tebet).where("dish_id", "=", latte).execute();
    // It names no channel, so the badge does not say it sells on dine in (review of #265).
    const nowhere = (await dishSellingPrices(db, owner.merchantId, tebet)).get(latte);
    expect(nowhere).toEqual({ price: 36_000, channel: null });
    expect(foodCostBadge({ kind: "item", basePrice: 30_000, openPrice: null }, 8_100, nowhere, "Tebet").label).toMatch(
      /^Food cost 22,5% dari harga Rp\s?36\.000 di cabang Tebet$/,
    );
    await db.updateTable("store_dish_prices").set({ is_available: true }).where("store_id", "=", tebet).where("dish_id", "=", latte).execute();
    // A disabled channel is skipped.
    await db.updateTable("store_channels").set({ is_enabled: false }).where("store_id", "=", tebet).where("channel", "=", "dine_in").execute();
    const latteSummary = { kind: "item", basePrice: 30_000, openPrice: null };
    const atTakeaway = (await dishSellingPrices(db, owner.merchantId, tebet)).get(latte);
    expect(atTakeaway).toEqual({ price: 38_000, channel: "takeaway" });
    // Rp8.100 of Tebet's Rp38.000 is 21,3%; of the base Rp30.000 it would be 27,0%, a share no branch
    // sells at. The row prints the base price, so the badge names the price it is a share of (#256),
    // and its accessible name says which channel and branch (#254).
    const badge = foodCostBadge(latteSummary, 8_100, atTakeaway, "Tebet");
    expect(badge.text).toMatch(/^Food cost 21,3% dari Rp\s?38\.000$/);
    expect(badge.label).toMatch(/^Food cost 21,3% dari harga bawa pulang Rp\s?38\.000 di cabang Tebet$/);
    // At the base price the row already shows, the badge stays short.
    expect(foodCostBadge(latteSummary, 8_100, { price: 30_000, channel: "dine_in" }, "Tebet")).toEqual({
      text: "Food cost 27,0%",
      label: expect.stringMatching(/^Food cost 27,0% dari harga makan di tempat Rp\s?30\.000 di cabang Tebet$/),
    });
    // A partner channel keeps its brand; no branch (merchant prices) names none.
    expect(foodCostBadge(latteSummary, 8_100, { price: 45_000, channel: "gofood" }, null).label).toMatch(/dari harga GoFood Rp\s?45\.000$/);
    expect(foodCostBadge(latteSummary, 8_100, undefined, null)).toEqual({ text: "Food cost 27,0%", label: expect.stringMatching(/^Food cost 27,0% dari harga Rp\s?30\.000$/) });
    // An open-price item has no fixed price to divide by, so its badge is rupiah.
    const openPrice = foodCostBadge({ ...latteSummary, openPrice: { min: 1, max: 2 } }, 8_100, atTakeaway, "Tebet");
    expect(openPrice.text).toContain("8.100");
    expect(openPrice.text).not.toContain("%");
    expect(openPrice.label).toMatch(/di cabang Tebet$/);

    await expect(saveDishRecipe(db, owner, latte, [{ ingredientId: foreign.id, qtyMilli: 1_000 }])).rejects.toThrow(/tidak ditemukan/);
    await expect(saveDishRecipe(db, owner, foreignDish, [{ ingredientId: coffee, qtyMilli: 1_000 }])).rejects.toThrow(/Item menu tidak ditemukan/);
    await expect(saveDishRecipe(db, other, latte, [])).rejects.toThrow(/Item menu tidak ditemukan/);
    await expect(
      saveDishRecipe(db, owner, latte, [
        { ingredientId: coffee, qtyMilli: 1_000 },
        { ingredientId: coffee, qtyMilli: 2_000 },
      ]),
    ).rejects.toThrow(/sekali/);
    // A refused save leaves the recipe as it was.
    expect(await getDishRecipe(db, owner.merchantId, latte)).toHaveLength(2);
  });

  it("keeps an ingredient's unit once it is used, and archiving takes it out of every recipe", async () => {
    const [{ id: coffee }] = await listIngredients(db, owner, tebet);
    await expect(updateIngredient(db, owner, coffee, { ...beans, unit: "ml" })).rejects.toThrow(/Satuan tidak bisa diganti/);
    // "Ubah bahan (semua cabang)" cannot set the merchant price to 0 either (review of #185).
    await expect(updateIngredient(db, owner, coffee, { ...beans, packCost: 0 })).rejects.toThrow("Harga beli harus lebih dari 0.");
    // The refused save left the merchant price alone (the store's own price is what the row shows).
    const merchantPrice = await db.selectFrom("ingredients").select("pack_cost").where("id", "=", coffee).executeTakeFirstOrThrow();
    expect(Number(merchantPrice.pack_cost)).toBe(250_000);
    const before = (await listIngredientChoices(db, owner.merchantId, null)).find((i) => i.id === coffee)!.price.pricedAt;
    await updateIngredient(db, owner, coffee, { ...beans, lowStockMilli: 100_000 });
    // Changing only the warning keeps the price's date; changing the price moves it.
    expect((await listIngredientChoices(db, owner.merchantId, null)).find((i) => i.id === coffee)!.price.pricedAt).toEqual(before);
    await updateIngredient(db, owner, coffee, { ...beans, packCost: 300_000 });
    expect((await listIngredientChoices(db, owner.merchantId, null)).find((i) => i.id === coffee)!.price.pricedAt.getTime()).toBeGreaterThan(before.getTime());
    expect((await dishFoodCosts(db, owner.merchantId)).get(latte)).toMatchObject({ foodCost: 9_180, lines: 2 });
    await expect(updateIngredient(db, other, coffee, beans)).rejects.toThrow(MenuError);

    await archiveIngredient(db, owner, coffee);
    expect((await getDishRecipe(db, owner.merchantId, latte)).map((l) => l.name)).toEqual(["Susu"]);
    expect((await listIngredients(db, owner, tebet)).map((i) => i.name)).toEqual(["Susu"]);
    // The history stays, and the name is free again.
    expect(await listIngredientMovements(db, owner, tebet)).toHaveLength(3);
    await createIngredient(db, owner, beans);

    await saveDishRecipe(db, owner, latte, []);
    expect((await dishFoodCosts(db, owner.merchantId)).has(latte)).toBe(false);
  });
  it("reads several recipes at once, prices at the menu's store, and counts only live items as users", async () => {
    const [coffee] = (await listIngredients(db, owner, tebet)).filter((i) => i.name === "Biji kopi");
    const shot = await createDish(db, owner, { ...item("Extra shot", 5_000), kind: "modifier" as const }, []);
    const gone = await createDish(db, owner, item("Kopi lama", 20_000), []);
    await saveDishRecipe(db, owner, shot, [{ ingredientId: coffee.id, qtyMilli: 9_000 }]);
    await saveDishRecipe(db, owner, gone, [{ ingredientId: coffee.id, qtyMilli: 9_000 }]);
    expect((await listIngredients(db, owner, tebet)).find((i) => i.id === coffee.id)).toMatchObject({ usedIn: 2, priceStale: false });
    await db.updateTable("dishes").set({ deleted_at: new Date() }).where("id", "=", gone).execute();
    expect((await listIngredients(db, owner, tebet)).find((i) => i.id === coffee.id)!.usedIn).toBe(1);
    // Archiving deletes the archived dish's line too, so the destructive confirm counts every line.
    expect((await listIngredients(db, owner, tebet)).find((i) => i.id === coffee.id)!.recipeLines).toBe(2);

    const recipes = await getRecipes(db, owner.merchantId, [shot, latte], tebet);
    expect(recipes.get(shot)).toEqual([expect.objectContaining({ name: "Biji kopi", qtyMilli: 9_000, cost: 2_250 })]);
    expect(recipes.has(latte)).toBe(false);
    expect((await getRecipes(db, other.merchantId, [shot])).size).toBe(0);

    // A price set long ago is flagged on the ingredient page.
    await db.updateTable("ingredients").set({ price_updated_at: new Date("2020-01-01") }).where("id", "=", coffee.id).execute();
    expect((await listIngredients(db, owner, tebet)).find((i) => i.id === coffee.id)!.priceStale).toBe(true);

    expect(await costStore(db, owner.merchantId, null)).toEqual({ id: tebet, name: "Tebet" });
    expect(await costStore(db, other.merchantId, null)).toEqual({ id: foreignStore, name: "Toko B" });
  });
  it("locks a unit for stock history alone, and lets an unused ingredient change it", async () => {
    // Only stock history, no recipe: still locked. Neither: the unit may change.
    const stocked = await createIngredient(db, owner, { name: "Gula pasir", unit: "g", packCost: 15_000, packQtyMilli: 1_000_000, lowStockMilli: null });
    await recordIngredientStock(db, owner, { storeId: tebet, ingredientId: stocked, action: "in", qtyMilli: 1_000_000 });
    await expect(updateIngredient(db, owner, stocked, { name: "Gula pasir", unit: "ml", packCost: 15_000, packQtyMilli: 1_000_000, lowStockMilli: null })).rejects.toThrow(
      /Satuan tidak bisa diganti/,
    );
    const fresh = await createIngredient(db, owner, { name: "Sirup", unit: "g", packCost: 60_000, packQtyMilli: 1_000_000, lowStockMilli: null });
    await updateIngredient(db, owner, fresh, { name: "Sirup", unit: "ml", packCost: 60_000, packQtyMilli: 1_000_000, lowStockMilli: null });
    expect((await listIngredientChoices(db, owner.merchantId, null)).find((i) => i.id === fresh)?.unit).toBe("ml");
  });

  it("refuses a delivery total of 0 and asks to confirm a price far from the one in use", async () => {
    const milk = await createIngredient(db, owner, { name: "Susu UHT", unit: "ml", packCost: 20_000, packQtyMilli: 1_000_000, lowStockMilli: null });
    const delivery = { storeId: tebet, ingredientId: milk, action: "in" as const, qtyMilli: 1_000_000 };
    await expect(recordIngredientStock(db, owner, { ...delivery, totalCost: 0 })).rejects.toThrow("Total harga harus lebih dari 0.");
    await expect(recordIngredientStock(db, owner, { ...delivery, totalCost: -5 })).rejects.toThrow("Total harga harus lebih dari 0.");
    // A typo with three extra zeros: refused until staff confirm it, and nothing is recorded meanwhile.
    await expect(recordIngredientStock(db, owner, { ...delivery, totalCost: 20_000_000 })).rejects.toThrow(/lebih dari 3 kali/);
    let [row] = (await listIngredients(db, owner, tebet)).filter((i) => i.id === milk);
    expect(row).toMatchObject({ onHandMilli: 0, price: { source: "merchant", packCost: 20_000 } });
    expect(await recordIngredientStock(db, owner, { ...delivery, totalCost: 60_000 })).toBe(1_000_000);
    expect(await recordIngredientStock(db, owner, { ...delivery, totalCost: 20_000_000, confirmPrice: true })).toBe(2_000_000);
    [row] = (await listIngredients(db, owner, tebet)).filter((i) => i.id === milk);
    expect(row.price).toMatchObject({ source: "store", packCost: 20_000_000, packQtyMilli: 1_000_000 });

    const trail = await db
      .selectFrom("settings_audit_log")
      .select(["old_value", "new_value"])
      .where("merchant_id", "=", owner.merchantId)
      .where("table_name", "=", "ingredient_store_prices")
      .where("record_id", "=", milk)
      .orderBy("id")
      .execute();
    expect(trail.map((t) => [t.old_value, t.new_value])).toEqual([
      [{ storeId: tebet, packCost: null }, { storeId: tebet, packCost: 60_000, packQtyMilli: 1_000_000, via: "delivery" }],
      [{ storeId: tebet, packCost: 60_000, packQtyMilli: 1_000_000 }, { storeId: tebet, packCost: 20_000_000, packQtyMilli: 1_000_000, via: "delivery" }],
    ]);
  });

  it("corrects a branch price or drops it back to the merchant price, with an audit row", async () => {
    const [milk] = (await listIngredients(db, owner, tebet)).filter((i) => i.name === "Susu UHT");
    await expect(setStorePrice(db, owner, tebet, milk.id, { packCost: 0, packQtyMilli: 1_000_000 })).rejects.toThrow("Total harga harus lebih dari 0.");
    // From the wrong Rp20.000.000 back to Rp21.000 is a big jump too, so it needs the same tick.
    await expect(setStorePrice(db, owner, tebet, milk.id, { packCost: 21_000, packQtyMilli: 1_000_000 })).rejects.toThrow(/lebih dari 3 kali/);
    await setStorePrice(db, owner, tebet, milk.id, { packCost: 21_000, packQtyMilli: 1_000_000 }, { confirmPrice: true });
    expect((await listIngredients(db, owner, tebet)).find((i) => i.id === milk.id)?.price).toMatchObject({ source: "store", packCost: 21_000 });
    await setStorePrice(db, owner, tebet, milk.id, null);
    expect((await listIngredients(db, owner, tebet)).find((i) => i.id === milk.id)?.price).toMatchObject({ source: "merchant", packCost: 20_000 });
    // Clearing again changes nothing and writes no audit row.
    await setStorePrice(db, owner, tebet, milk.id, null);
    // Another merchant's store or ingredient is refused.
    await expect(setStorePrice(db, owner, foreignStore, milk.id, { packCost: 21_000, packQtyMilli: 1_000_000 })).rejects.toThrow(MenuError);
    await expect(setStorePrice(db, other, foreignStore, milk.id, { packCost: 21_000, packQtyMilli: 1_000_000 })).rejects.toThrow(MenuError);

    const trail = await db
      .selectFrom("settings_audit_log")
      .select(["new_value"])
      .where("table_name", "=", "ingredient_store_prices")
      .where("record_id", "=", milk.id)
      .orderBy("id")
      .execute();
    expect(trail.slice(2).map((t) => t.new_value)).toEqual([
      { storeId: tebet, packCost: 21_000, packQtyMilli: 1_000_000, via: "correction" },
      { storeId: tebet, packCost: null, via: "correction" },
    ]);
  });

  // #455: owners see branches with stock below zero without opening every branch's ingredient page.
  it("lists the branches with ingredients below zero, for the stores the account manages", async () => {
    const [milk] = (await listIngredients(db, owner, tebet)).filter((i) => i.name === "Susu UHT");
    await db
      .insertInto("ingredient_stock")
      .values({ merchant_id: owner.merchantId, store_id: tebet, ingredient_id: milk.id, qty_on_hand_milli: -50_000 })
      .onConflict((oc) => oc.columns(["store_id", "ingredient_id"]).doUpdateSet({ qty_on_hand_milli: -50_000 }))
      .execute();
    expect(await negativeStockStores(db, owner)).toEqual([{ storeId: tebet, storeName: "Tebet", count: 1 }]);
    expect(await negativeStockStores(db, other)).toEqual([]);
  });
});
