import "server-only";
import { sql, type Kysely, type RawBuilder } from "kysely";
import type { SellingPrice } from "@/lib/costing/badge";
import { costOf } from "@/lib/costing/quantity";
import type { DB } from "@/server/db/types";
import type { ReportFilter } from "@/server/reports/filters";
import { COUNTED } from "@/server/reports/sales";
import { ordersWhere, type ReportScope } from "@/server/reports/scope";

/*
 * Food cost (ADR-051). Two kinds:
 * - standard: what a dish costs by its recipe at a store's current prices (dishFoodCosts), for the menu;
 * - actual: what orders took from ingredient stock when they went to the kitchen, valued then (foodCostSummary,
 *   foodCostItems), for a period. Profit and loss (#151) builds on these. They read exactly the orders
 *   the day close counts (ordersWhere + COUNTED; Laporan's sales read SOLD since #372) and, like it, group customizations under their
 *   top-level item and leave voided items out.
 * A top-level item none of whose lines took an ingredient is uncosted: its dish had no recipe when it
 * went to the kitchen, or it has not yet (waiting for payment). It is counted apart, never as 0. A customization without a recipe
 * (for example "less ice") adds nothing to its item's cost.
 */

export interface DishFoodCost {
  /** Sum of the recipe lines, each rounded to whole rupiah. */
  foodCost: number;
  lines: number;
  /** When the oldest price it uses was set; Studio flags a price older than 30 days. */
  oldestPriceAt: Date;
}

/** One ingredient's price at a store: its last purchase there, else the merchant's price. */
export interface IngredientPrice {
  packCost: number;
  packQtyMilli: number;
  pricedAt: Date;
  source: "store" | "merchant";
}

export function pickPrice(
  merchant: { pack_cost: string; pack_qty_milli: string; price_updated_at: Date },
  store: { pack_cost: string | null; pack_qty_milli: string | null; priced_at: Date | null },
): IngredientPrice {
  if (store.pack_cost !== null && store.pack_qty_milli !== null && store.priced_at !== null) {
    return { packCost: Number(store.pack_cost), packQtyMilli: Number(store.pack_qty_milli), pricedAt: store.priced_at, source: "store" };
  }
  return { packCost: Number(merchant.pack_cost), packQtyMilli: Number(merchant.pack_qty_milli), pricedAt: merchant.price_updated_at, source: "merchant" };
}

/**
 * Standard food cost of the merchant's dishes that have a recipe, at one store's prices (its last
 * purchase price per ingredient, else the merchant's), or at the merchant's prices without a store.
 * A dish missing from the map has no recipe.
 */
export async function dishFoodCosts(
  db: Kysely<DB>,
  merchantId: string,
  options: { storeId?: string | null; dishIds?: readonly string[] } = {},
): Promise<Map<string, DishFoodCost>> {
  if (options.dishIds && options.dishIds.length === 0) return new Map();
  let query = db
    .selectFrom("recipe_lines as r")
    .innerJoin("ingredients as i", (join) => join.onRef("i.id", "=", "r.ingredient_id").onRef("i.merchant_id", "=", "r.merchant_id"))
    // An archived dish keeps its recipe lines (deleteDish only soft-deletes), but it is not on the
    // menu: its recipe must not count as "the merchant keeps recipes" or be costed.
    .innerJoin("dishes as d", (join) => join.onRef("d.id", "=", "r.dish_id").onRef("d.merchant_id", "=", "r.merchant_id"))
    // Without a store no price row matches the nil id, so every line takes the merchant price.
    .leftJoin("ingredient_store_prices as sp", (join) =>
      join
        .onRef("sp.ingredient_id", "=", "i.id")
        .onRef("sp.merchant_id", "=", "i.merchant_id")
        .on("sp.store_id", "=", options.storeId ?? "00000000-0000-0000-0000-000000000000"),
    )
    .select(["r.dish_id", "r.qty_milli", "i.pack_cost", "i.pack_qty_milli", "i.price_updated_at", "sp.pack_cost as store_pack_cost", "sp.pack_qty_milli as store_pack_qty_milli", "sp.priced_at"])
    .where("r.merchant_id", "=", merchantId)
    .where("i.deleted_at", "is", null)
    .where("d.deleted_at", "is", null);
  if (options.dishIds) query = query.where("r.dish_id", "in", [...options.dishIds]);
  const costs = new Map<string, DishFoodCost>();
  for (const row of await query.execute()) {
    const price = pickPrice(row, { pack_cost: row.store_pack_cost, pack_qty_milli: row.store_pack_qty_milli, priced_at: row.priced_at });
    const line = costOf(Number(row.qty_milli), price.packCost, price.packQtyMilli);
    const current = costs.get(row.dish_id);
    costs.set(row.dish_id, {
      foodCost: (current?.foodCost ?? 0) + line,
      lines: (current?.lines ?? 0) + 1,
      oldestPriceAt: current && current.oldestPriceAt < price.pricedAt ? current.oldestPriceAt : price.pricedAt,
    });
  }
  return costs;
}

/** The channels whose price a food-cost share divides by, in order: the first a store has enabled. */
const SHARE_CHANNELS = ["dine_in", "takeaway", "delivery", "grabfood", "gofood", "shopeefood"] as const;

/**
 * What each of the merchant's dishes sells for at one store: the denominator of a food-cost share
 * whose cost is priced at that same store (dishFoodCosts with the same store). Per dish it is the
 * price on the first of the store's enabled channels (dine in, then takeaway, then the others) where
 * the dish is available, falling back to the dish's base price where that channel sets none, as the
 * guest menu does (`price ?? base_price`). A dish sold only on takeaway takes its takeaway price. A
 * dish available on none of them, or not sold at the store at all (#421), takes the first enabled
 * channel's price. Without a store, or for a
 * store with no channel enabled, every dish takes its base price.
 */
export async function dishSellingPrices(
  db: Kysely<DB>,
  merchantId: string,
  storeId: string | null,
  dishIds?: readonly string[],
): Promise<Map<string, SellingPrice>> {
  if (dishIds && dishIds.length === 0) return new Map();
  let channels: string[] = [];
  if (storeId) {
    const enabled = await db
      .selectFrom("store_channels as sc")
      .innerJoin("stores as s", "s.id", "sc.store_id")
      .select("sc.channel")
      .where("s.merchant_id", "=", merchantId)
      .where("sc.store_id", "=", storeId)
      .where("sc.is_enabled", "=", true)
      .execute();
    const codes = new Set(enabled.map((row) => row.channel));
    channels = SHARE_CHANNELS.filter((code) => codes.has(code));
  }
  const [dishes, overrides, notSold] = await Promise.all([
    db
      .selectFrom("dishes as d")
      .select(["d.id", "d.base_price"])
      .where("d.merchant_id", "=", merchantId)
      .where("d.deleted_at", "is", null)
      .$if(dishIds !== undefined, (query) => query.where("d.id", "in", [...dishIds!]))
      .execute(),
    storeId && channels.length > 0
      ? db
          .selectFrom("store_dish_prices as p")
          .innerJoin("dishes as d", "d.id", "p.dish_id")
          .select(["p.dish_id", "p.channel", "p.price", "p.is_available"])
          .where("d.merchant_id", "=", merchantId)
          .where("p.store_id", "=", storeId)
          .where("p.channel", "in", channels)
          .$if(dishIds !== undefined, (query) => query.where("p.dish_id", "in", [...dishIds!]))
          .execute()
      : [],
    storeId ? db.selectFrom("store_dish_not_sold").select("dish_id").where("store_id", "=", storeId).execute() : [],
  ]);
  const notSoldHere = new Set(notSold.map((row) => row.dish_id));
  const overrideOf = new Map(overrides.map((row) => [`${row.dish_id}:${row.channel}`, row]));
  const prices = new Map<string, SellingPrice>();
  for (const dish of dishes) {
    // No saved row means the base price and available, as getDishStorePrices reads it.
    const at = (channel: string) => overrideOf.get(`${dish.id}:${channel}`);
    const onSale = notSoldHere.has(dish.id) ? undefined : channels.find((code) => at(code)?.is_available !== false);
    // On sale nowhere: still the first enabled channel's price, but no channel is named, so the
    // sentence does not claim the dish sells there (#275).
    const priced = onSale ?? channels[0];
    const price = priced === undefined ? null : (at(priced)?.price ?? null);
    // The channel is kept so the screen can say which price the share is of (#256).
    prices.set(dish.id, { price: Number(price ?? dish.base_price), channel: onSale ?? null });
  }
  return prices;
}

/**
 * Each counted top-level item of the period: what it sold for (with its customizations) and what its
 * lines took from ingredient stock, null when none did.
 */
function rootsQuery(scope: ReportScope, filter: ReportFilter): RawBuilder<unknown> {
  const where = ordersWhere(scope, filter);
  return sql`
    WITH RECURSIVE counted AS (SELECT o.id, o.store_id, o.business_date FROM orders o WHERE ${where} AND ${COUNTED}),
    tree AS (
      SELECT oi.id, oi.id AS root_id, oi.voided_at, oi.line_total
        FROM order_items oi WHERE oi.order_id IN (SELECT id FROM counted) AND oi.depth = 0
      UNION ALL
      SELECT c.id, t.root_id, coalesce(c.voided_at, t.voided_at), c.line_total
        FROM order_items c JOIN tree t ON c.parent_order_item_id = t.id),
    costs AS (
      SELECT m.order_item_id, -sum(m.value) AS food_cost
        FROM ingredient_movements m
       WHERE m.merchant_id = ${scope.merchantId}::uuid
         AND m.order_item_id IN (SELECT id FROM tree)
         AND m.type IN ('sale', 'sale_void')
       GROUP BY m.order_item_id),
    lines AS (
      SELECT t.root_id,
             sum(t.line_total) FILTER (WHERE t.voided_at IS NULL) AS amount,
             sum(c.food_cost) FILTER (WHERE t.voided_at IS NULL) AS food_cost
        FROM tree t LEFT JOIN costs c ON c.order_item_id = t.id
       GROUP BY t.root_id),
    roots AS (
      SELECT oi.id AS order_item_id, oi.order_id, k.store_id, k.business_date, oi.dish_id, oi.name_snapshot AS name, oi.qty,
             l.amount, l.food_cost
        FROM order_items oi
        JOIN lines l ON l.root_id = oi.id
        JOIN counted k ON k.id = oi.order_id
       WHERE oi.voided_at IS NULL)`;
}

export interface FoodCostSummary {
  total: { foodCost: number; costedItems: number; uncostedItems: number };
  /** `amount` is the store's item sales, `costedAmount` the part of it whose items took ingredients. */
  stores: { storeId: string; name: string; foodCost: number; costedItems: number; uncostedItems: number; amount: number; costedAmount: number }[];
  /**
   * Top-level dishes sold; `amount` is the sales report's amount, `foodCost` only of the costed ones.
   * Both are per top-level dish, with its customizations inside: a dish also sold as another dish's
   * add-on counts there under that dish, not here, exactly as in the sales report's per-dish rows.
   */
  dishes: { dishId: string; name: string; qty: number; amount: number; foodCost: number; uncostedQty: number }[];
}

const n = (value: unknown) => Number(value ?? 0);

/** Actual food cost of a period, in total, per store and per dish. */
export async function foodCostSummary(db: Kysely<DB>, scope: ReportScope, filter: ReportFilter): Promise<FoodCostSummary> {
  const roots = rootsQuery(scope, filter);
  const [stores, dishes] = await Promise.all([
    sql<{ store_id: string; name: string; food_cost: string; costed: number; uncosted: number; amount: string; costed_amount: string }>`
      ${roots}
      SELECT r.store_id, s.name, coalesce(sum(r.food_cost), 0) AS food_cost,
             coalesce(sum(r.amount), 0) AS amount,
             coalesce(sum(r.amount) FILTER (WHERE r.food_cost IS NOT NULL), 0) AS costed_amount,
             count(*) FILTER (WHERE r.food_cost IS NOT NULL)::int AS costed,
             count(*) FILTER (WHERE r.food_cost IS NULL)::int AS uncosted
        FROM roots r JOIN stores s ON s.id = r.store_id AND s.merchant_id = ${scope.merchantId}::uuid
       GROUP BY r.store_id, s.name
       ORDER BY s.name`.execute(db),
    sql<{ dish_id: string; name: string; qty: string; amount: string; food_cost: string; uncosted_qty: string }>`
      ${roots}
      SELECT r.dish_id, min(r.name) AS name, sum(r.qty) AS qty, sum(r.amount) AS amount,
             coalesce(sum(r.food_cost), 0) AS food_cost,
             coalesce(sum(r.qty) FILTER (WHERE r.food_cost IS NULL), 0) AS uncosted_qty
        FROM roots r
       GROUP BY r.dish_id
       ORDER BY food_cost DESC, name`.execute(db),
  ]);
  const storeRows = stores.rows.map((r) => ({
    storeId: r.store_id,
    name: r.name,
    foodCost: n(r.food_cost),
    costedItems: r.costed,
    uncostedItems: r.uncosted,
    amount: n(r.amount),
    costedAmount: n(r.costed_amount),
  }));
  return {
    total: {
      foodCost: storeRows.reduce((sum, r) => sum + r.foodCost, 0),
      costedItems: storeRows.reduce((sum, r) => sum + r.costedItems, 0),
      uncostedItems: storeRows.reduce((sum, r) => sum + r.uncostedItems, 0),
    },
    stores: storeRows,
    dishes: dishes.rows.map((r) => ({
      dishId: r.dish_id,
      name: r.name,
      qty: n(r.qty),
      amount: n(r.amount),
      foodCost: n(r.food_cost),
      uncostedQty: n(r.uncosted_qty),
    })),
  };
}

export interface ItemFoodCost {
  orderItemId: string;
  orderId: string;
  storeId: string;
  businessDate: string;
  dishId: string;
  name: string;
  qty: number;
  amount: number;
  /** Null when no line of the item took an ingredient. */
  foodCost: number | null;
}

/** Actual food cost per top-level order item of a period, oldest business date first, a page at a time. */
export async function foodCostItems(
  db: Kysely<DB>,
  scope: ReportScope,
  filter: ReportFilter,
  page: { limit: number; offset?: number },
): Promise<ItemFoodCost[]> {
  const limit = Math.min(Math.max(1, Math.trunc(page.limit)), 1000);
  const offset = Math.max(0, Math.trunc(page.offset ?? 0));
  const { rows } = await sql<{
    order_item_id: string;
    order_id: string;
    store_id: string;
    business_date: string;
    dish_id: string;
    name: string;
    qty: number;
    amount: string;
    food_cost: string | null;
  }>`
    ${rootsQuery(scope, filter)}
    SELECT r.order_item_id, r.order_id, r.store_id, r.business_date::text AS business_date, r.dish_id, r.name, r.qty, r.amount, r.food_cost
      FROM roots r
     ORDER BY r.business_date, r.order_id, r.order_item_id
     LIMIT ${limit} OFFSET ${offset}`.execute(db);
  return rows.map((r) => ({
    orderItemId: r.order_item_id,
    orderId: r.order_id,
    storeId: r.store_id,
    businessDate: r.business_date,
    dishId: r.dish_id,
    name: r.name,
    qty: r.qty,
    amount: n(r.amount),
    foodCost: r.food_cost === null ? null : n(r.food_cost),
  }));
}
