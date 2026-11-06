import { sql, type Kysely } from "kysely";
import { artKindOfCategories, toArtKind, type ArtKind } from "@/lib/menu/art-kind";
import { GUEST_MAX_DEPTH } from "@/lib/ordering/guest-order";
import { stockSoldOut } from "@/server/counter/catalog";
import type { DB } from "@/server/db/types";
import type { TreeGroupRow, TreeOptionRow, TreeRows } from "./menu-tree";

/*
 * The rows `buildModifierTree` turns into a guest menu's customizations (#364): the groups and options
 * of the given dishes, level by level, where a level's options are dishes whose groups are the next
 * level. The guest menu prices them for one store and channel; Studio's preview reads the base prices.
 */

/** A store and channel to price options for; null reads each option's own price with its dish's switch ignored. */
export type ModifierPricing = { storeId: string; channel: string } | null;

export interface ModifierRows extends TreeRows {
  /** How many levels a guest sees at this merchant: its `max_modifier_depth`, at most `GUEST_MAX_DEPTH`. */
  maxDepth: number;
}

export const NO_MODIFIERS: ModifierRows = { groupsByDish: new Map(), optionsByGroup: new Map(), maxDepth: 1 };

/**
 * Groups are read one level past the deepest a guest order may go, so a required group there marks its
 * option as one the guest cannot complete. Each level's groups and options are read together; options
 * carry the most specific price: store and channel, then store, then channel, then the option's own.
 */
export async function loadModifierRows(
  db: Kysely<DB>,
  merchantId: string,
  dishIds: readonly string[],
  pricing: ModifierPricing,
  /** `images`: also read each option dish's primary photo, in one query (the guest menu does; Studio's checks do not). */
  opts: { images?: boolean } = {},
): Promise<ModifierRows> {
  const settings = await db.selectFrom("merchant_settings").select("max_modifier_depth").where("merchant_id", "=", merchantId).executeTakeFirst();
  const maxDepth = Math.max(1, Math.min(settings?.max_modifier_depth ?? 1, GUEST_MAX_DEPTH));
  const groupsByDish = new Map<string, TreeGroupRow[]>();
  const optionsByGroup = new Map<string, TreeOptionRow[]>();
  const optionRows: (Omit<TreeOptionRow, "priceDelta" | "sold_out" | "image" | "artKind"> & { price_delta: string | number; track_stock: boolean; qty_on_hand: string | number | null; auto_sold_out: boolean | null })[] = [];
  const seen = new Set<string>();

  let parents = [...new Set(dishIds)];
  for (let level = 1; level <= maxDepth + 1 && parents.length; level += 1) {
    for (const id of parents) seen.add(id);
    const [groups, options] = await Promise.all([
      db
        .selectFrom("customization_groups")
        .select(["id", "parent_dish_id", "name", "name_en", "min_select", "max_select"])
        .where("merchant_id", "=", merchantId)
        .where("parent_dish_id", "in", parents)
        .orderBy("sort_order")
        .orderBy("name")
        .execute(),
      // One level past the deepest only its groups are needed.
      level > maxDepth ? Promise.resolve([]) : optionsOf(db, merchantId, parents, pricing),
    ]);
    for (const group of groups) groupsByDish.set(group.parent_dish_id, [...(groupsByDish.get(group.parent_dish_id) ?? []), group]);
    optionRows.push(...options);
    // The schema refuses loops (check_customization_cycle), and the level cap bounds this walk anyway.
    parents = [...new Set(options.map((option) => option.child_dish_id))].filter((id) => !seen.has(id));
  }

  const overrideFor = pricing ? await overrides(db, optionRows.map((option) => option.id), pricing) : new Map<string, number>();
  const childIds = optionRows.map((option) => option.child_dish_id);
  const [imageFor, artFor] = opts.images
    ? await Promise.all([stills(db, merchantId, childIds), artKinds(db, merchantId, childIds)])
    : [new Map<string, string>(), new Map<string, ArtKind>()];
  for (const { price_delta, track_stock, qty_on_hand, auto_sold_out, ...option } of optionRows) {
    // No stock row reads as none on hand, as Counter's `isSoldOut` does; Studio's preview (no store) has no stock.
    const soldOut = pricing !== null && stockSoldOut({ trackStock: track_stock, autoSoldOut: auto_sold_out ?? true, qtyOnHand: qty_on_hand === null ? null : Number(qty_on_hand) });
    const row: TreeOptionRow = { ...option, priceDelta: overrideFor.get(option.id) ?? Number(price_delta), sold_out: soldOut, image: imageFor.get(option.child_dish_id) ?? null, artKind: artFor.get(option.child_dish_id) };
    optionsByGroup.set(option.group_id, [...(optionsByGroup.get(option.group_id) ?? []), row]);
  }
  return { groupsByDish, optionsByGroup, maxDepth };
}

/** The options of every group of the given dishes, in menu order: active, undeleted option dishes only. */
function optionsOf(db: Kysely<DB>, merchantId: string, parents: string[], pricing: ModifierPricing) {
  const base = db
    .selectFrom("customization_options as o")
    .innerJoin("customization_groups as g", "g.id", "o.group_id")
    .innerJoin("dishes as child", "child.id", "o.child_dish_id")
    .where("o.merchant_id", "=", merchantId)
    .where("g.merchant_id", "=", merchantId)
    .where("child.merchant_id", "=", merchantId)
    .where("g.parent_dish_id", "in", parents)
    .where("child.deleted_at", "is", null)
    .where("child.is_active", "=", true)
    .orderBy("o.sort_order")
    .orderBy("child.name");
  const columns = ["o.id", "o.group_id", "o.child_dish_id", "o.price_delta", "o.is_default", "o.max_qty", "child.name", "child.name_en", "child.track_stock"] as const;
  if (!pricing) {
    return base
      .select([...columns, sql<boolean | null>`null`.as("is_available"), sql<string | null>`null`.as("qty_on_hand"), sql<boolean | null>`null`.as("auto_sold_out")])
      .execute();
  }
  return base
    .leftJoin("store_dish_prices as cp", (join) =>
      join.onRef("cp.dish_id", "=", "child.id").on("cp.store_id", "=", pricing.storeId).on("cp.channel", "=", pricing.channel),
    )
    // An add-on the store does not sell (#421) is left out, as the till leaves it out (snapshot.ts).
    .where(({ not, exists, selectFrom }) =>
      not(exists(selectFrom("store_dish_not_sold as ns").select("ns.dish_id").whereRef("ns.dish_id", "=", "child.id").where("ns.store_id", "=", pricing.storeId))),
    )
    .leftJoin("store_stock as ss", (join) => join.onRef("ss.dish_id", "=", "child.id").on("ss.store_id", "=", pricing.storeId))
    .select([...columns, "cp.is_available", "ss.qty_on_hand", "ss.auto_sold_out"])
    .execute();
}

/** The still photo of each dish's primary image (an animated one keeps its first frame), in one query. */
async function stills(db: Kysely<DB>, merchantId: string, dishIds: string[]): Promise<Map<string, string>> {
  const ids = [...new Set(dishIds)];
  if (!ids.length) return new Map();
  const rows = await db
    .selectFrom("dish_images as i")
    .innerJoin("dishes as d", "d.id", "i.dish_id")
    .select(["i.dish_id", "i.url", "i.still_url", "i.is_animated"])
    .where("d.merchant_id", "=", merchantId)
    .where("i.dish_id", "in", ids)
    .where("i.is_primary", "=", true)
    .execute();
  return new Map(rows.map((row) => [row.dish_id, row.is_animated && row.still_url ? row.still_url : row.url]));
}

/** The sample-picture kind of each dish, from its categories in menu order (ORD2-15b); a dish in none is left out, so it reads "umum". */
async function artKinds(db: Kysely<DB>, merchantId: string, dishIds: string[]): Promise<Map<string, ArtKind>> {
  const ids = [...new Set(dishIds)];
  if (!ids.length) return new Map();
  const rows = await db
    .selectFrom("category_dishes as cd")
    .innerJoin("categories as c", "c.id", "cd.category_id")
    .select(["cd.dish_id", "c.art_kind"])
    .where("c.merchant_id", "=", merchantId)
    .where("cd.dish_id", "in", ids)
    .orderBy("c.sort_order")
    .orderBy("c.name")
    .orderBy("c.id")
    .execute();
  const byDish = new Map<string, ArtKind[]>();
  for (const row of rows) byDish.set(row.dish_id, [...(byDish.get(row.dish_id) ?? []), toArtKind(row.art_kind)]);
  return new Map([...byDish].map(([dishId, kinds]) => [dishId, artKindOfCategories(kinds)]));
}

async function overrides(db: Kysely<DB>, optionIds: string[], pricing: NonNullable<ModifierPricing>): Promise<Map<string, number>> {
  if (!optionIds.length) return new Map();
  const rows = await db
    .selectFrom("option_price_overrides")
    .select(["option_id", "store_id", "channel", "price_delta"])
    .where("option_id", "in", optionIds)
    .where((eb) => eb.or([eb("store_id", "is", null), eb("store_id", "=", pricing.storeId)]))
    .where((eb) => eb.or([eb("channel", "is", null), eb("channel", "=", pricing.channel)]))
    .execute();
  const best = new Map<string, { rank: number; delta: number }>();
  for (const row of rows) {
    const rank = (row.store_id ? 2 : 0) + (row.channel ? 1 : 0);
    const current = best.get(row.option_id);
    if (!current || rank > current.rank) best.set(row.option_id, { rank, delta: Number(row.price_delta) });
  }
  return new Map([...best].map(([id, { delta }]) => [id, delta]));
}
