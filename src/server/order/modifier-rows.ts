import { sql, type Kysely } from "kysely";
import { GUEST_MAX_DEPTH } from "@/lib/ordering/guest-order";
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
export async function loadModifierRows(db: Kysely<DB>, merchantId: string, dishIds: readonly string[], pricing: ModifierPricing): Promise<ModifierRows> {
  const settings = await db.selectFrom("merchant_settings").select(["max_modifier_depth", "order_ui_version"]).where("merchant_id", "=", merchantId).executeTakeFirst();
  const maxDepth = Math.max(1, Math.min(settings?.max_modifier_depth ?? 1, GUEST_MAX_DEPTH));
  const groupsByDish = new Map<string, TreeGroupRow[]>();
  const optionsByGroup = new Map<string, TreeOptionRow[]>();
  const optionRows: (Omit<TreeOptionRow, "priceDelta"> & { price_delta: string | number })[] = [];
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

  // UI v2 shows the option dish's photo beside the option (ORD2-12d): one query for all of them, and none for classic.
  const stills = settings?.order_ui_version === "v2" ? await coverStills(db, merchantId, [...new Set(optionRows.map((option) => option.child_dish_id))]) : new Map<string, string>();
  const overrideFor = pricing ? await overrides(db, optionRows.map((option) => option.id), pricing) : new Map<string, number>();
  for (const { price_delta, ...option } of optionRows) {
    const imageSrc = stills.get(option.child_dish_id);
    const row: TreeOptionRow = { ...option, priceDelta: overrideFor.get(option.id) ?? Number(price_delta), ...(imageSrc ? { imageSrc } : {}) };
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
  const columns = ["o.id", "o.group_id", "o.child_dish_id", "o.price_delta", "o.is_default", "o.max_qty", "child.name", "child.name_en"] as const;
  if (!pricing) return base.select([...columns, sql<boolean | null>`null`.as("is_available")]).execute();
  return base
    .leftJoin("store_dish_prices as cp", (join) =>
      join.onRef("cp.dish_id", "=", "child.id").on("cp.store_id", "=", pricing.storeId).on("cp.channel", "=", pricing.channel),
    )
    // An add-on the store does not sell (#421) is left out, as the till leaves it out (snapshot.ts).
    .where(({ not, exists, selectFrom }) =>
      not(exists(selectFrom("store_dish_not_sold as ns").select("ns.dish_id").whereRef("ns.dish_id", "=", "child.id").where("ns.store_id", "=", pricing.storeId))),
    )
    .select([...columns, "cp.is_available"])
    .execute();
}

/**
 * The cover photo of each dish as a still frame, by dish id. An animated cover without a stored still
 * has none: an option's photo never moves, so it is left out rather than played.
 */
async function coverStills(db: Kysely<DB>, merchantId: string, dishIds: string[]): Promise<Map<string, string>> {
  if (!dishIds.length) return new Map();
  const rows = await db
    .selectFrom("dish_images as i")
    .innerJoin("dishes as d", "d.id", "i.dish_id")
    .select(["i.dish_id", "i.url", "i.is_animated", "i.still_url"])
    .where("d.merchant_id", "=", merchantId)
    .where("i.dish_id", "in", dishIds)
    .where("i.is_primary", "=", true)
    .execute();
  const stills = new Map<string, string>();
  for (const row of rows) {
    const still = row.is_animated ? row.still_url : row.url;
    if (still) stills.set(row.dish_id, still);
  }
  return stills;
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
