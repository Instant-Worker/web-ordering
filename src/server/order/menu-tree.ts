import type { ArtKind } from "@/lib/menu/art-kind";
import { pickCapacity } from "@/lib/menu/selection-rule";
import { GUEST_OPTION_QTY_MAX } from "@/lib/ordering/guest-order";
import type { ModifierGroup, ModifierOption } from "@/types/ordering";

/*
 * A dish's customizations for the guest menu, at every level (#364). The option of a group is a dish of
 * its own, and that dish's groups are the next level. `buildOrderLines` (src/server/counter/orders.ts)
 * walks the same rows when it prices an order, so what this leaves out is what the server would refuse.
 */

export interface TreeGroupRow {
  id: string;
  parent_dish_id: string;
  name: string;
  name_en: string | null;
  min_select: number;
  max_select: number;
}

export interface TreeOptionRow {
  id: string;
  group_id: string;
  child_dish_id: string;
  name: string;
  name_en: string | null;
  /** The option's dish on the store's channel; false hides the option. */
  is_available: boolean | null;
  /** Out of stock at this store (`stockSoldOut`); the server refuses such an option with 409, so the guest menu leaves it out. */
  sold_out?: boolean;
  /** The still photo of the option's dish, when the guest menu asks for photos; never an animation (PM C2.5). */
  image?: string | null;
  /** The kind of sample picture of the option dish's category, when the guest menu asks for photos; absent means "umum" (ORD2-15b). */
  artKind?: ArtKind;
  /** The option's price on this store and channel, overrides applied. */
  priceDelta: number;
  /** Studio's "Langsung terpilih" (#447). */
  is_default?: boolean;
  /** Studio's "Boleh diambil berapa kali": how many one unit of the parent may take (#447). */
  max_qty?: number;
}

export interface TreeRows {
  /** Groups by the dish they customize, in menu order. */
  groupsByDish: Map<string, TreeGroupRow[]>;
  /** Options by group, in menu order. */
  optionsByGroup: Map<string, TreeOptionRow[]>;
}

/**
 * The groups of `dishId`, with each option's own groups below it, down to `maxDepth` levels. `complete`
 * is false when a required group cannot be filled: too little capacity left (see below), or a required group deeper
 * than `maxDepth`. Such an option is left out of its group, so the level above decides, the way a
 * required level-1 group with too few options marks the dish sold out.
 */
export function buildModifierTree(dishId: string, rows: TreeRows, maxDepth: number, level = 1): { groups: ModifierGroup[]; complete: boolean } {
  const groupRows = rows.groupsByDish.get(dishId) ?? [];
  if (level > maxDepth) return { groups: [], complete: groupRows.every((group) => group.min_select === 0) };

  const groups: ModifierGroup[] = [];
  let complete = true;
  for (const row of groupRows) {
    const modifierOptions: ModifierOption[] = [];
    for (const option of rows.optionsByGroup.get(row.id) ?? []) {
      if (option.is_available === false || option.sold_out) continue;
      const below = buildModifierTree(option.child_dish_id, rows, maxDepth, level + 1);
      if (!below.complete) continue;
      const maxQty = Math.min(option.max_qty ?? 1, GUEST_OPTION_QTY_MAX);
      modifierOptions.push({
        id: option.id,
        name: option.name,
        nameEn: option.name_en ?? undefined,
        priceDeltaRupiah: option.priceDelta,
        ...(maxQty > 1 ? { maxQty } : {}),
        ...(option.image ? { images: [option.image] } : {}),
        // Sent with a photo too, for the sample picture shown if the photo fails to load; "umum" is what its absence means.
        ...(option.artKind && option.artKind !== "umum" ? { artKind: option.artKind } : {}),
        ...(option.is_default ? { isDefault: true as const } : {}),
        ...(below.groups.length ? { modifierGroups: below.groups } : {}),
      });
    }
    // The group's min counts units, as the server does (buildOrderLines): one option taken up to 3 times fills "pilih 3".
    if (pickCapacity(modifierOptions) < row.min_select) complete = false;
    // A group with nothing left to pick is not shown: below level 1 always, and at level 1 when it is
    // optional (#543). A required one stays at level 1, so the dish reads Habis and Studio can name
    // the group (#449, shortRequiredGroups).
    if (modifierOptions.length === 0 && (level > 1 || row.min_select === 0)) continue;
    groups.push({
      id: row.id,
      name: row.name,
      nameEn: row.name_en ?? undefined,
      helperText: "",
      minSelections: row.min_select,
      maxSelections: row.max_select,
      modifierOptions,
    });
  }
  return { groups, complete };
}
