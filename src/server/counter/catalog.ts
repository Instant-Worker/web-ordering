import type { Kysely } from "kysely";
import type { DB } from "@/server/db/types";

/*
 * The menu as Servana Counter sees it at one store: every dish of the merchant with its price and
 * availability per channel, stock, and customizations at every level (ADR-007). The same loader
 * prices orders on the server and fills the device's offline copy, so both use one set of rules.
 */

export interface CatalogDish {
  id: string;
  name: string;
  kind: "item" | "modifier";
  sku: string | null;
  plu: string | null;
  basePrice: number;
  taxCategoryId: string | null;
  isActive: boolean;
  trackStock: boolean;
  qtyOnHand: number | null;
  autoSoldOut: boolean;
  lowStockAt: number | null;
  /** Price and availability per channel; a channel without a row sells at the base price. */
  channelPrices: Map<string, { price: number | null; isAvailable: boolean }>;
  categoryIds: string[];
  imageUrl: string | null;
  /** Sold only on Counter, at a price the cashier types within this range; null for a fixed price. */
  openPrice: { min: number; max: number } | null;
  /** Button colour on Counter (#rrggbb), or null for the default. */
  buttonColor: string | null;
  /** The store does not sell it at all (`store_dish_not_sold`, #421): off the till, and not "Habis". */
  notSoldHere: boolean;
}

export interface CatalogGroup {
  id: string;
  parentDishId: string;
  name: string;
  minSelect: number;
  maxSelect: number;
  sortOrder: number;
  optionIds: string[];
}

export interface CatalogOption {
  id: string;
  groupId: string;
  childDishId: string;
  priceDelta: number;
  isDefault: boolean;
  maxQty: number;
  sortOrder: number;
  overrides: { storeId: string | null; channel: string | null; priceDelta: number }[];
}

export interface Catalog {
  merchantId: string;
  storeId: string;
  categories: { id: string; name: string; sortOrder: number; dishIds: string[] }[];
  dishes: Map<string, CatalogDish>;
  groups: Map<string, CatalogGroup>;
  groupsByDish: Map<string, CatalogGroup[]>;
  options: Map<string, CatalogOption>;
}

export async function loadCatalog(db: Kysely<DB>, merchantId: string, storeId: string): Promise<Catalog> {
  const [dishRows, priceRows, stockRows, categoryRows, groupRows, optionRows, overrideRows, imageRows] = await Promise.all([
    db
      .selectFrom("dishes")
      .select([
        "id",
        "name",
        "kind",
        "sku",
        "plu",
        "base_price",
        "tax_category_id",
        "is_active",
        "track_stock",
        "is_open_price",
        "open_price_min",
        "open_price_max",
        "counter_color",
        (eb) =>
          eb
            .exists(eb.selectFrom("store_dish_not_sold as ns").select("ns.dish_id").whereRef("ns.dish_id", "=", "dishes.id").where("ns.store_id", "=", storeId))
            .as("not_sold_here"),
      ])
      .where("merchant_id", "=", merchantId)
      .where("deleted_at", "is", null)
      .execute(),
    db
      .selectFrom("store_dish_prices as p")
      .innerJoin("dishes as d", "d.id", "p.dish_id")
      .select(["p.dish_id", "p.channel", "p.price", "p.is_available"])
      .where("p.store_id", "=", storeId)
      .where("d.merchant_id", "=", merchantId)
      .execute(),
    db
      .selectFrom("store_stock as s")
      .innerJoin("dishes as d", "d.id", "s.dish_id")
      .select(["s.dish_id", "s.qty_on_hand", "s.auto_sold_out", "s.low_stock_at"])
      .where("s.store_id", "=", storeId)
      .where("d.merchant_id", "=", merchantId)
      .execute(),
    db
      .selectFrom("categories as c")
      .leftJoin("category_dishes as cd", "cd.category_id", "c.id")
      .select(["c.id", "c.name", "c.sort_order", "cd.dish_id", "cd.sort_order as dishSort"])
      .where("c.merchant_id", "=", merchantId)
      .orderBy("c.sort_order")
      .orderBy("c.name")
      .orderBy("c.id")
      .orderBy("cd.sort_order")
      .execute(),
    db
      .selectFrom("customization_groups")
      .select(["id", "parent_dish_id", "name", "min_select", "max_select", "sort_order"])
      .where("merchant_id", "=", merchantId)
      .orderBy("sort_order")
      .orderBy("name")
      .execute(),
    db
      .selectFrom("customization_options")
      .select(["id", "group_id", "child_dish_id", "price_delta", "is_default", "max_qty", "sort_order"])
      .where("merchant_id", "=", merchantId)
      .orderBy("sort_order")
      .execute(),
    db
      .selectFrom("option_price_overrides as o")
      .innerJoin("customization_options as co", "co.id", "o.option_id")
      .select(["o.option_id", "o.store_id", "o.channel", "o.price_delta"])
      .where("co.merchant_id", "=", merchantId)
      .where((eb) => eb.or([eb("o.store_id", "is", null), eb("o.store_id", "=", storeId)]))
      .execute(),
    db
      .selectFrom("dish_images as i")
      .innerJoin("dishes as d", "d.id", "i.dish_id")
      .select(["i.dish_id", "i.url", "i.still_url", "i.is_animated"])
      .where("d.merchant_id", "=", merchantId)
      .where("i.is_primary", "=", true)
      .execute(),
  ]);

  const dishes = new Map<string, CatalogDish>();
  for (const row of dishRows) {
    dishes.set(row.id, {
      id: row.id,
      name: row.name,
      kind: row.kind as CatalogDish["kind"],
      sku: row.sku,
      plu: row.plu,
      basePrice: Number(row.base_price),
      taxCategoryId: row.tax_category_id,
      isActive: row.is_active,
      trackStock: row.track_stock,
      qtyOnHand: null,
      autoSoldOut: true,
      lowStockAt: null,
      channelPrices: new Map(),
      categoryIds: [],
      imageUrl: null,
      openPrice: row.is_open_price ? { min: Number(row.open_price_min), max: Number(row.open_price_max) } : null,
      buttonColor: row.counter_color,
      notSoldHere: Boolean(row.not_sold_here),
    });
  }
  for (const row of priceRows) {
    dishes.get(row.dish_id)?.channelPrices.set(row.channel, {
      price: row.price === null ? null : Number(row.price),
      isAvailable: row.is_available,
    });
  }
  for (const row of stockRows) {
    const dish = dishes.get(row.dish_id);
    if (!dish) continue;
    dish.qtyOnHand = Number(row.qty_on_hand);
    dish.autoSoldOut = row.auto_sold_out;
    dish.lowStockAt = row.low_stock_at === null ? null : Number(row.low_stock_at);
  }
  for (const row of imageRows) {
    const dish = dishes.get(row.dish_id);
    // Counter shows a still picture; an animated photo has its first frame kept next to it.
    if (dish) dish.imageUrl = row.is_animated && row.still_url ? row.still_url : row.url;
  }

  const categories: Catalog["categories"] = [];
  for (const row of categoryRows) {
    let category = categories.find((c) => c.id === row.id);
    if (!category) {
      category = { id: row.id, name: row.name, sortOrder: row.sort_order, dishIds: [] };
      categories.push(category);
    }
    const dish = row.dish_id ? dishes.get(row.dish_id) : undefined;
    if (dish && row.dish_id) {
      category.dishIds.push(row.dish_id);
      dish.categoryIds.push(row.id);
    }
  }

  const groups = new Map<string, CatalogGroup>();
  const groupsByDish = new Map<string, CatalogGroup[]>();
  for (const row of groupRows) {
    const group: CatalogGroup = {
      id: row.id,
      parentDishId: row.parent_dish_id,
      name: row.name,
      minSelect: row.min_select,
      maxSelect: row.max_select,
      sortOrder: row.sort_order,
      optionIds: [],
    };
    groups.set(row.id, group);
    groupsByDish.set(row.parent_dish_id, [...(groupsByDish.get(row.parent_dish_id) ?? []), group]);
  }

  const options = new Map<string, CatalogOption>();
  for (const row of optionRows) {
    options.set(row.id, {
      id: row.id,
      groupId: row.group_id,
      childDishId: row.child_dish_id,
      priceDelta: Number(row.price_delta),
      isDefault: row.is_default,
      maxQty: row.max_qty,
      sortOrder: row.sort_order,
      overrides: [],
    });
    groups.get(row.group_id)?.optionIds.push(row.id);
  }
  for (const row of overrideRows) {
    options.get(row.option_id)?.overrides.push({ storeId: row.store_id, channel: row.channel, priceDelta: Number(row.price_delta) });
  }

  return { merchantId, storeId, categories, dishes, groups, groupsByDish, options };
}

/** The dish's price on a channel at this store. */
export function dishPrice(dish: CatalogDish, channel: string): number {
  return dish.channelPrices.get(channel)?.price ?? dish.basePrice;
}

/** Out of stock: tracked, set to sell out by itself, and none on hand (a tracked dish with no stock row counts as none). */
export function stockSoldOut(stock: { trackStock: boolean; autoSoldOut: boolean; qtyOnHand: number | null }): boolean {
  return stock.trackStock && stock.autoSoldOut && (stock.qtyOnHand ?? 0) <= 0;
}

export function isSoldOut(dish: CatalogDish): boolean {
  return stockSoldOut(dish);
}

/** Whether the till lists the item: active, and sold at this store (#421). */
export function onCounterMenu(dish: CatalogDish): boolean {
  return dish.isActive && !dish.notSoldHere;
}

/**
 * The till's category chips: only items on the till (#421), and a category whose every item the store
 * does not sell is left off, so no empty chip (Hermes on #533). One empty in Studio stays as it was.
 */
export function counterCategories(catalog: Pick<Catalog, "categories" | "dishes">): { id: string; name: string; dishIds: string[] }[] {
  return catalog.categories.flatMap((c) => {
    const dishIds = c.dishIds.filter((id) => {
      const dish = catalog.dishes.get(id);
      return dish !== undefined && onCounterMenu(dish);
    });
    return c.dishIds.length > 0 && dishIds.length === 0 ? [] : [{ id: c.id, name: c.name, dishIds }];
  });
}

/**
 * "Habis" on Counter (#397): out of stock, or switched off on every channel the till sells, which is
 * what Studio's Stok › "Tandai habis" does. Off on only some channels is "not sold on this channel"
 * there, and the till says "Tidak dijual" instead.
 */
export function markedSoldOut(dish: CatalogDish, channels: readonly string[]): boolean {
  // Not sold at this store is not "Habis" (#421): the item is off the till, and off Habis lists.
  if (dish.notSoldHere) return false;
  if (isSoldOut(dish)) return true;
  return channels.length > 0 && channels.every((channel) => dish.channelPrices.get(channel)?.isAvailable === false);
}

/** Whether the dish can be sold on the channel now: active, sold at the store, switched on, not out of stock. */
export function isDishAvailable(dish: CatalogDish, channel: string): boolean {
  return onCounterMenu(dish) && dish.channelPrices.get(channel)?.isAvailable !== false && !isSoldOut(dish);
}

/** The option's extra price on a channel: store and channel override, then store, then channel, then the option's own. */
export function optionPrice(option: CatalogOption, storeId: string, channel: string): number {
  let best: { rank: number; delta: number } | null = null;
  for (const override of option.overrides) {
    if (override.storeId !== null && override.storeId !== storeId) continue;
    if (override.channel !== null && override.channel !== channel) continue;
    const rank = (override.storeId ? 2 : 0) + (override.channel ? 1 : 0);
    if (!best || rank > best.rank) best = { rank, delta: override.priceDelta };
  }
  return best?.delta ?? option.priceDelta;
}
