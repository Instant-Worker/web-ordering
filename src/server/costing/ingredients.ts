import "server-only";
import { sql, type Kysely } from "kysely";
import { costOf, isPriceStale, priceJumps, type IngredientUnit } from "@/lib/costing/quantity";
import type { DB } from "@/server/db/types";
import { pickPrice, type IngredientPrice } from "./report";
import { MenuError, audit, type Actor } from "@/server/menu/service";
import { accessibleStoreIds } from "@/server/stores/access";
import { STOCK_OUT_REASONS, assertStore, type StockAction, type StockOutReason } from "@/server/menu/stock";

/*
 * Ingredients and recipes as Studio staff edit them (ADR-051). Ingredients are merchant-wide; their
 * stock is per store and changes only through `ingredient_movements` (a trigger keeps the balance).
 * Recipes are lines on a dish; a customization option uses its child dish's recipe.
 */

export const RECIPE_MAX_LINES = 30;

export interface IngredientRow {
  id: string;
  name: string;
  unit: IngredientUnit;
  /** The merchant's purchase price. */
  packCost: number;
  packQtyMilli: number;
  /** What costs use at the store asked for: its last purchase price, else the merchant's. */
  price: IngredientPrice;
  /** The price is older than 30 days. */
  priceStale: boolean;
  lowStockMilli: number | null;
  /** At the store asked for; 0 when nothing was recorded there. */
  onHandMilli: number;
  /** "negative" when sales took more than was recorded: the shelf needs counting. */
  state: "ok" | "low" | "out" | "negative";
  /** Dishes whose recipe uses it, counting only dishes still on the menu. */
  usedIn: number;
  /** Every recipe line that uses it, archived dishes included: what archiving removes. */
  recipeLines: number;
}

export interface IngredientChoice {
  id: string;
  name: string;
  unit: IngredientUnit;
  /** At the store asked for, or the merchant's price without one. */
  price: IngredientPrice;
}

/**
 * The store whose prices the menu list costs dishes at: the first active store, by name, the staff
 * member may open. Null (merchant prices) when there is none.
 */
export async function costStore(
  db: Kysely<DB>,
  merchantId: string,
  membershipId: string | null,
): Promise<{ id: string; name: string } | null> {
  const allowed = await accessibleStoreIds(db, merchantId, membershipId);
  if (allowed && allowed.size === 0) return null;
  let query = db.selectFrom("stores").select(["id", "name"]).where("merchant_id", "=", merchantId).where("is_active", "=", true).where("deleted_at", "is", null);
  if (allowed) query = query.where("id", "in", [...allowed]);
  const row = await query.orderBy("name").orderBy("id").limit(1).executeTakeFirst();
  return row ? { id: row.id, name: row.name } : null;
}

/** The merchant's ingredients for a recipe picker, by name, priced at one store or at the merchant's prices. */
export async function listIngredientChoices(db: Kysely<DB>, merchantId: string, storeId: string | null): Promise<IngredientChoice[]> {
  const rows = await db
    .selectFrom("ingredients as i")
    // Without a store no price row matches the nil id, so the merchant price is used.
    .leftJoin("ingredient_store_prices as sp", (join) =>
      join
        .onRef("sp.ingredient_id", "=", "i.id")
        .onRef("sp.merchant_id", "=", "i.merchant_id")
        .on("sp.store_id", "=", storeId ?? "00000000-0000-0000-0000-000000000000"),
    )
    .select(["i.id", "i.name", "i.unit", "i.pack_cost", "i.pack_qty_milli", "i.price_updated_at", "sp.pack_cost as store_pack_cost", "sp.pack_qty_milli as store_pack_qty_milli", "sp.priced_at"])
    .where("i.merchant_id", "=", merchantId)
    .where("i.deleted_at", "is", null)
    .orderBy("i.name")
    .execute();
  return rows.map((row) => ({
    id: row.id,
    name: row.name,
    unit: row.unit as IngredientUnit,
    price: pickPrice(row, { pack_cost: row.store_pack_cost, pack_qty_milli: row.store_pack_qty_milli, priced_at: row.priced_at }),
  }));
}

export interface IngredientInput {
  name: string;
  unit: IngredientUnit;
  packCost: number;
  packQtyMilli: number;
  lowStockMilli: number | null;
}

export function ingredientState(onHandMilli: number, lowStockMilli: number | null): IngredientRow["state"] {
  if (onHandMilli < 0) return "negative";
  if (onHandMilli === 0) return "out";
  if (lowStockMilli !== null && onHandMilli <= lowStockMilli) return "low";
  return "ok";
}

/**
 * The active stores the account manages where at least one live ingredient is below zero (#455):
 * sales took more than was recorded, so the shelf needs counting. For Home and the Stock pages, so an
 * owner sees it without opening every branch's ingredient page.
 */
export async function negativeStockStores(db: Kysely<DB>, actor: Actor): Promise<{ storeId: string; storeName: string; count: number }[]> {
  const allowed = await accessibleStoreIds(db, actor.merchantId, actor.membershipId);
  if (allowed && allowed.size === 0) return [];
  const rows = await db
    .selectFrom("ingredient_stock as s")
    .innerJoin("stores as st", (join) => join.onRef("st.id", "=", "s.store_id").onRef("st.merchant_id", "=", "s.merchant_id"))
    .innerJoin("ingredients as i", (join) => join.onRef("i.id", "=", "s.ingredient_id").onRef("i.merchant_id", "=", "s.merchant_id"))
    .select(["st.id", "st.name", (eb) => eb.fn.countAll<string>().as("n")])
    .where("s.merchant_id", "=", actor.merchantId)
    .where(sql<boolean>`s.qty_on_hand_milli < 0`)
    .where("i.deleted_at", "is", null)
    .where("st.is_active", "=", true)
    .where("st.deleted_at", "is", null)
    .$if(allowed !== null, (query) => query.where("st.id", "in", [...allowed!]))
    .groupBy(["st.id", "st.name"])
    .orderBy("st.name")
    .execute();
  return rows.map((row) => ({ storeId: row.id, storeName: row.name, count: Number(row.n) }));
}

/** The merchant's ingredients, by name, with what one store has on hand. */
export async function listIngredients(db: Kysely<DB>, actor: Actor, storeId: string): Promise<IngredientRow[]> {
  await assertStore(db, actor, storeId);
  const rows = await db
    .selectFrom("ingredients as i")
    .leftJoin("ingredient_stock as s", (join) => join.onRef("s.ingredient_id", "=", "i.id").on("s.store_id", "=", storeId))
    .leftJoin("ingredient_store_prices as sp", (join) => join.onRef("sp.ingredient_id", "=", "i.id").on("sp.store_id", "=", storeId))
    .select((eb) => [
      "i.id",
      "i.name",
      "i.unit",
      "i.pack_cost",
      "i.pack_qty_milli",
      "i.price_updated_at",
      "i.low_stock_milli",
      "s.qty_on_hand_milli",
      "sp.pack_cost as store_pack_cost",
      "sp.pack_qty_milli as store_pack_qty_milli",
      "sp.priced_at",
      eb
        .selectFrom("recipe_lines as r")
        .innerJoin("dishes as d", "d.id", "r.dish_id")
        .select((x) => x.fn.countAll<string>().as("n"))
        .whereRef("r.ingredient_id", "=", "i.id")
        .where("d.deleted_at", "is", null)
        .as("used_in"),
      // Archiving deletes every recipe line, archived dishes' included, so the confirm needs this count.
      eb
        .selectFrom("recipe_lines as r")
        .select((x) => x.fn.countAll<string>().as("n"))
        .whereRef("r.ingredient_id", "=", "i.id")
        .where("r.merchant_id", "=", actor.merchantId)
        .as("recipe_lines"),
    ])
    .where("i.merchant_id", "=", actor.merchantId)
    .where("i.deleted_at", "is", null)
    .orderBy("i.name")
    .execute();
  return rows.map((row) => {
    const onHandMilli = Number(row.qty_on_hand_milli ?? 0);
    const lowStockMilli = row.low_stock_milli === null ? null : Number(row.low_stock_milli);
    const price = pickPrice(row, { pack_cost: row.store_pack_cost, pack_qty_milli: row.store_pack_qty_milli, priced_at: row.priced_at });
    return {
      id: row.id,
      name: row.name,
      unit: row.unit as IngredientUnit,
      packCost: Number(row.pack_cost),
      packQtyMilli: Number(row.pack_qty_milli),
      price,
      priceStale: isPriceStale(price.pricedAt),
      lowStockMilli,
      onHandMilli,
      state: ingredientState(onHandMilli, lowStockMilli),
      usedIn: Number(row.used_in ?? 0),
      recipeLines: Number(row.recipe_lines ?? 0),
    };
  });
}

function checkInput(input: IngredientInput) {
  const name = input.name.trim();
  if (!name) throw new MenuError("Isi nama bahan.");
  if (name.length > 80) throw new MenuError("Nama bahan paling panjang 80 huruf.");
  // The same rule as a store's own purchase price: a merchant price of 0 would make every dish using
  // this ingredient free at every branch that has no price of its own, and priceJumps cannot flag the
  // jump because it returns false when the current price is 0.
  checkPurchasePrice(input, { cost: "Harga beli harus lebih dari 0.", qty: "Isi jumlah per kemasan lebih dari 0." });
  return { ...input, name };
}

/**
 * The one rule for any purchase price (the merchant's, a delivery's, a branch correction): a whole
 * rupiah amount above 0 for a quantity above 0. Every caller goes through it, so none can pick a
 * weaker check.
 */
function checkPurchasePrice(
  price: { packCost: number; packQtyMilli: number },
  messages: { cost: string; qty: string } = { cost: "Total harga harus lebih dari 0.", qty: "Jumlah harus lebih dari 0." },
) {
  if (!Number.isSafeInteger(price.packCost) || price.packCost <= 0) throw new MenuError(messages.cost);
  if (!Number.isSafeInteger(price.packQtyMilli) || price.packQtyMilli <= 0) throw new MenuError(messages.qty);
}

async function ingredientOf(db: Kysely<DB>, actor: Actor, id: string) {
  const row = await db
    .selectFrom("ingredients")
    .selectAll()
    .where("merchant_id", "=", actor.merchantId)
    .where("id", "=", id)
    .where("deleted_at", "is", null)
    .executeTakeFirst();
  if (!row) throw new MenuError("Bahan tidak ditemukan.");
  return row;
}

async function nameTaken(db: Kysely<DB>, actor: Actor, name: string, exceptId?: string) {
  let query = db
    .selectFrom("ingredients")
    .select("id")
    .where("merchant_id", "=", actor.merchantId)
    .where("deleted_at", "is", null)
    .where((eb) => eb(eb.fn("lower", [eb.fn("btrim", ["name"])]), "=", name.toLowerCase()));
  if (exceptId) query = query.where("id", "!=", exceptId);
  return Boolean(await query.executeTakeFirst());
}

export async function createIngredient(db: Kysely<DB>, actor: Actor, raw: IngredientInput): Promise<string> {
  const input = checkInput(raw);
  return db.transaction().execute(async (trx) => {
    if (await nameTaken(trx, actor, input.name)) throw new MenuError(`Bahan bernama ${input.name} sudah ada.`);
    const row = await trx
      .insertInto("ingredients")
      .values({
        merchant_id: actor.merchantId,
        name: input.name,
        unit: input.unit,
        pack_cost: input.packCost,
        pack_qty_milli: input.packQtyMilli,
        low_stock_milli: input.lowStockMilli,
      })
      .returning("id")
      .executeTakeFirstOrThrow();
    await audit(trx, actor, "ingredients", row.id, undefined, input);
    return row.id;
  });
}

/**
 * Changes an ingredient. Its unit is fixed once a recipe or a movement uses it: the quantities
 * already stored would otherwise silently mean grams where they meant millilitres.
 */
export async function updateIngredient(db: Kysely<DB>, actor: Actor, id: string, raw: IngredientInput): Promise<void> {
  const input = checkInput(raw);
  await db.transaction().execute(async (trx) => {
    const current = await ingredientOf(trx, actor, id);
    if (await nameTaken(trx, actor, input.name, id)) throw new MenuError(`Bahan bernama ${input.name} sudah ada.`);
    if (current.unit !== input.unit) {
      // One query: is it on a recipe line or in the ledger? `ingredientOf` already refused another merchant's id.
      const { used } = await trx
        .selectNoFrom((eb) => [
          eb
            .or([
              eb.exists(eb.selectFrom("recipe_lines").select("id").where("ingredient_id", "=", id)),
              eb.exists(eb.selectFrom("ingredient_movements").select("id").where("ingredient_id", "=", id)),
            ])
            .as("used"),
        ])
        .executeTakeFirstOrThrow();
      if (used) throw new MenuError("Satuan tidak bisa diganti karena bahan ini sudah dipakai resep atau punya catatan stok.");
    }
    await trx
      .updateTable("ingredients")
      .set({
        name: input.name,
        unit: input.unit,
        pack_cost: input.packCost,
        pack_qty_milli: input.packQtyMilli,
        low_stock_milli: input.lowStockMilli,
        updated_at: new Date(),
        // The price's date moves only when the price does, so an old price still reads as old.
        ...(Number(current.pack_cost) !== input.packCost || Number(current.pack_qty_milli) !== input.packQtyMilli ? { price_updated_at: new Date() } : {}),
      })
      .where("id", "=", id)
      .where("merchant_id", "=", actor.merchantId)
      .execute();
    await audit(
      trx,
      actor,
      "ingredients",
      id,
      { name: current.name, unit: current.unit, packCost: Number(current.pack_cost), packQtyMilli: Number(current.pack_qty_milli) },
      input,
    );
  });
}

/** Removes an ingredient from use: it leaves every recipe; its stock history stays. */
export async function archiveIngredient(db: Kysely<DB>, actor: Actor, id: string): Promise<void> {
  await db.transaction().execute(async (trx) => {
    const current = await ingredientOf(trx, actor, id);
    await trx.deleteFrom("recipe_lines").where("ingredient_id", "=", id).where("merchant_id", "=", actor.merchantId).execute();
    await trx.updateTable("ingredients").set({ deleted_at: new Date() }).where("id", "=", id).where("merchant_id", "=", actor.merchantId).execute();
    await audit(trx, actor, "ingredients", id, { name: current.name }, { archived: true });
  });
}

export interface IngredientStockChange {
  storeId: string;
  ingredientId: string;
  action: StockAction;
  /** Thousandths of the unit: what came in or went out, or what is on the shelf for a count. */
  qtyMilli: number;
  outReason?: StockOutReason;
  note?: string | null;
  /** What a delivery cost in total, in rupiah; without it the delivery is valued at the purchase price. */
  totalCost?: number | null;
  /** Staff confirmed a delivery price more than PRICE_JUMP times away from the price in use. */
  confirmPrice?: boolean;
}


const JUMP_MESSAGE =
  "Harga per satuan ini lebih dari 3 kali berbeda dari harga sekarang. Periksa total dan jumlahnya, lalu centang konfirmasi kalau memang benar.";

/**
 * Records one change and returns the new on-hand. As for dishes, a count records only the
 * difference from what the system expected, and a count that matches records nothing.
 */
export async function recordIngredientStock(db: Kysely<DB>, actor: Actor, change: IngredientStockChange): Promise<number> {
  return db.transaction().execute(async (trx) => {
    await assertStore(trx, actor, change.storeId);
    const ingredient = await ingredientOf(trx, actor, change.ingredientId);
    const current = await trx
      .selectFrom("ingredient_stock")
      .select("qty_on_hand_milli")
      .where("store_id", "=", change.storeId)
      .where("ingredient_id", "=", change.ingredientId)
      .forUpdate()
      .executeTakeFirst();
    const onHand = Number(current?.qty_on_hand_milli ?? 0);
    const note = change.note?.trim() || null;
    const storePrice = await trx
      .selectFrom("ingredient_store_prices")
      .select(["pack_cost", "pack_qty_milli", "priced_at"])
      .where("store_id", "=", change.storeId)
      .where("ingredient_id", "=", change.ingredientId)
      .executeTakeFirst();
    const price = pickPrice(ingredient, storePrice ?? { pack_cost: null, pack_qty_milli: null, priced_at: null });
    const value = (qty: number) => costOf(qty, price.packCost, price.packQtyMilli);

    let type: string;
    let qty: number;
    let worth: number;
    let reason: string | null = note;
    if (change.action === "in") {
      if (change.qtyMilli <= 0) throw new MenuError("Jumlah masuk harus lebih dari 0.");
      type = "stock_in";
      qty = change.qtyMilli;
      worth = change.totalCost ?? value(qty);
      // A delivery with what it cost is the store's last purchase price from now on (ADR-051). A zero
      // would make every dish using it cost nothing, and a typo would reprice them all, so both are checked.
      if (change.totalCost != null) {
        const next = { packCost: change.totalCost, packQtyMilli: qty };
        checkPurchasePrice(next);
        if (priceJumps(price, next) && !change.confirmPrice) throw new MenuError(JUMP_MESSAGE);
        await writeStorePrice(trx, actor, change.storeId, change.ingredientId, storePrice ?? null, next, "delivery");
      }
    } else if (change.action === "out") {
      if (change.qtyMilli <= 0) throw new MenuError("Jumlah keluar harus lebih dari 0.");
      const why = change.outReason ?? "other";
      if (why === "other" && !note) throw new MenuError("Tulis alasan bahan keluar.");
      type = why === "waste" ? "waste" : "stock_out";
      qty = -change.qtyMilli;
      worth = value(qty);
      reason = [STOCK_OUT_REASONS[why], note].filter(Boolean).join(": ");
    } else {
      if (change.qtyMilli < 0) throw new MenuError("Hasil hitung tidak boleh kurang dari 0.");
      type = "opname";
      qty = change.qtyMilli - onHand;
      if (qty === 0) return onHand;
      // Less on the shelf than the system expected is stock gone without a sale: say why.
      if (qty < 0 && !note) throw new MenuError("Hasil hitung lebih sedikit dari catatan. Tulis alasannya di catatan.");
      worth = value(qty);
      reason = note ?? "Hitung ulang";
    }

    await trx
      .insertInto("ingredient_movements")
      .values({
        merchant_id: actor.merchantId,
        store_id: change.storeId,
        ingredient_id: change.ingredientId,
        type,
        qty_milli: qty,
        value: worth,
        reason: reason?.slice(0, 300) ?? null,
        created_by: actor.membershipId,
      })
      .execute();
    return onHand + qty;
  });
}

type StorePriceRow = { pack_cost: string; pack_qty_milli: string; priced_at: Date };

async function writeStorePrice(
  trx: Kysely<DB>,
  actor: Actor,
  storeId: string,
  ingredientId: string,
  before: StorePriceRow | null,
  next: { packCost: number; packQtyMilli: number } | null,
  via: "delivery" | "correction",
) {
  if (next) {
    const priced = { pack_cost: next.packCost, pack_qty_milli: next.packQtyMilli, priced_at: new Date() };
    await trx
      .insertInto("ingredient_store_prices")
      .values({ merchant_id: actor.merchantId, store_id: storeId, ingredient_id: ingredientId, ...priced })
      .onConflict((oc) => oc.columns(["store_id", "ingredient_id"]).doUpdateSet(priced))
      .execute();
  } else {
    await trx.deleteFrom("ingredient_store_prices").where("merchant_id", "=", actor.merchantId).where("store_id", "=", storeId).where("ingredient_id", "=", ingredientId).execute();
  }
  // Who set a branch's price, and from what, as for every other price edit.
  await audit(
    trx,
    actor,
    "ingredient_store_prices",
    ingredientId,
    before ? { storeId, packCost: Number(before.pack_cost), packQtyMilli: Number(before.pack_qty_milli) } : { storeId, packCost: null },
    next ? { storeId, ...next, via } : { storeId, packCost: null, via },
  );
}

/**
 * Corrects a branch's purchase price without moving stock, or with `null` removes it so the branch
 * uses the merchant's price again. A price far from the one in use needs `confirmPrice`.
 */
export async function setStorePrice(
  db: Kysely<DB>,
  actor: Actor,
  storeId: string,
  ingredientId: string,
  next: { packCost: number; packQtyMilli: number } | null,
  options: { confirmPrice?: boolean } = {},
): Promise<void> {
  if (next) checkPurchasePrice(next);
  await db.transaction().execute(async (trx) => {
    await assertStore(trx, actor, storeId);
    const ingredient = await ingredientOf(trx, actor, ingredientId);
    const before = await trx
      .selectFrom("ingredient_store_prices")
      .select(["pack_cost", "pack_qty_milli", "priced_at"])
      .where("store_id", "=", storeId)
      .where("ingredient_id", "=", ingredientId)
      .forUpdate()
      .executeTakeFirst();
    if (next && !options.confirmPrice) {
      const current = pickPrice(ingredient, before ?? { pack_cost: null, pack_qty_milli: null, priced_at: null });
      if (priceJumps(current, next)) throw new MenuError(JUMP_MESSAGE);
    }
    if (!next && !before) return;
    await writeStorePrice(trx, actor, storeId, ingredientId, before ?? null, next, "correction");
  });
}

export interface IngredientMovementRow {
  id: string;
  ingredientName: string;
  unit: IngredientUnit;
  type: string;
  qtyMilli: number;
  value: number;
  reason: string | null;
  createdAt: Date;
  byName: string | null;
}

/** The latest ingredient changes at one store, newest first. */
export async function listIngredientMovements(db: Kysely<DB>, actor: Actor, storeId: string, limit = 20): Promise<IngredientMovementRow[]> {
  await assertStore(db, actor, storeId);
  const rows = await db
    .selectFrom("ingredient_movements as m")
    .innerJoin("ingredients as i", "i.id", "m.ingredient_id")
    .leftJoin("memberships as ms", "ms.id", "m.created_by")
    .leftJoin("users as u", "u.id", "ms.user_id")
    .select(["m.id", "i.name", "i.unit", "m.type", "m.qty_milli", "m.value", "m.reason", "m.created_at", "u.full_name as by_name"])
    .where("m.merchant_id", "=", actor.merchantId)
    .where("m.store_id", "=", storeId)
    .orderBy("m.created_at", "desc")
    .limit(limit)
    .execute();
  return rows.map((row) => ({
    id: row.id,
    ingredientName: row.name,
    unit: row.unit as IngredientUnit,
    type: row.type,
    qtyMilli: Number(row.qty_milli),
    value: Number(row.value),
    reason: row.reason,
    createdAt: row.created_at,
    byName: row.by_name,
  }));
}

export interface RecipeLine {
  ingredientId: string;
  name: string;
  unit: IngredientUnit;
  qtyMilli: number;
  /** This line's cost at the store's price (or the merchant's), whole rupiah. */
  cost: number;
  price: IngredientPrice;
}

/** A dish's recipe in its saved order, costed at one store's prices or the merchant's. */
export async function getDishRecipe(db: Kysely<DB>, merchantId: string, dishId: string, storeId: string | null = null): Promise<RecipeLine[]> {
  return (await getRecipes(db, merchantId, [dishId], storeId)).get(dishId) ?? [];
}

/** Several dishes' recipes at once (a dish's customization options), keyed by dish; a dish without one is missing. */
export async function getRecipes(
  db: Kysely<DB>,
  merchantId: string,
  dishIds: readonly string[],
  storeId: string | null = null,
): Promise<Map<string, RecipeLine[]>> {
  const recipes = new Map<string, RecipeLine[]>();
  if (dishIds.length === 0) return recipes;
  const rows = await db
    .selectFrom("recipe_lines as r")
    .innerJoin("ingredients as i", (join) => join.onRef("i.id", "=", "r.ingredient_id").onRef("i.merchant_id", "=", "r.merchant_id"))
    // Without a store no price row matches the nil id, so the merchant price is used.
    .leftJoin("ingredient_store_prices as sp", (join) =>
      join
        .onRef("sp.ingredient_id", "=", "i.id")
        .onRef("sp.merchant_id", "=", "i.merchant_id")
        .on("sp.store_id", "=", storeId ?? "00000000-0000-0000-0000-000000000000"),
    )
    .select(["r.dish_id", "r.ingredient_id", "i.name", "i.unit", "r.qty_milli", "i.pack_cost", "i.pack_qty_milli", "i.price_updated_at", "sp.pack_cost as store_pack_cost", "sp.pack_qty_milli as store_pack_qty_milli", "sp.priced_at"])
    .where("r.merchant_id", "=", merchantId)
    .where("r.dish_id", "in", [...dishIds])
    .where("i.deleted_at", "is", null)
    .orderBy("r.sort_order")
    .orderBy("i.name")
    .execute();
  for (const row of rows) {
    const price = pickPrice(row, { pack_cost: row.store_pack_cost, pack_qty_milli: row.store_pack_qty_milli, priced_at: row.priced_at });
    const lines = recipes.get(row.dish_id) ?? [];
    lines.push({
      ingredientId: row.ingredient_id,
      name: row.name,
      unit: row.unit as IngredientUnit,
      qtyMilli: Number(row.qty_milli),
      cost: costOf(Number(row.qty_milli), price.packCost, price.packQtyMilli),
      price,
    });
    recipes.set(row.dish_id, lines);
  }
  return recipes;
}

/** Replaces a dish's recipe. An empty list removes it, so the dish has no food cost again. */
export async function saveDishRecipe(
  db: Kysely<DB>,
  actor: Actor,
  dishId: string,
  lines: readonly { ingredientId: string; qtyMilli: number }[],
): Promise<void> {
  if (lines.length > RECIPE_MAX_LINES) throw new MenuError(`Resep paling banyak ${RECIPE_MAX_LINES} bahan.`);
  const ids = lines.map((line) => line.ingredientId);
  if (new Set(ids).size !== ids.length) throw new MenuError("Setiap bahan cukup sekali di resep. Gabungkan jumlahnya.");
  if (lines.some((line) => line.qtyMilli <= 0)) throw new MenuError("Jumlah setiap bahan harus lebih dari 0.");
  await db.transaction().execute(async (trx) => {
    const dish = await trx
      .selectFrom("dishes")
      .select("id")
      .where("merchant_id", "=", actor.merchantId)
      .where("id", "=", dishId)
      .where("deleted_at", "is", null)
      .forUpdate()
      .executeTakeFirst();
    if (!dish) throw new MenuError("Item menu tidak ditemukan.");
    if (ids.length) {
      const found = await trx
        .selectFrom("ingredients")
        .select("id")
        .where("merchant_id", "=", actor.merchantId)
        .where("id", "in", ids)
        .where("deleted_at", "is", null)
        .execute();
      if (found.length !== ids.length) throw new MenuError("Ada bahan yang tidak ditemukan. Muat ulang halaman.");
    }
    const before = await trx.selectFrom("recipe_lines").select(["ingredient_id", "qty_milli"]).where("dish_id", "=", dishId).where("merchant_id", "=", actor.merchantId).execute();
    await trx.deleteFrom("recipe_lines").where("dish_id", "=", dishId).where("merchant_id", "=", actor.merchantId).execute();
    if (lines.length) {
      await trx
        .insertInto("recipe_lines")
        .values(lines.map((line, index) => ({ merchant_id: actor.merchantId, dish_id: dishId, ingredient_id: line.ingredientId, qty_milli: line.qtyMilli, sort_order: index })))
        .execute();
    }
    await audit(trx, actor, "recipe_lines", dishId, before.map((r) => ({ ingredientId: r.ingredient_id, qtyMilli: Number(r.qty_milli) })), lines);
  });
}
