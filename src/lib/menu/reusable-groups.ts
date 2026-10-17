/*
 * A customization group belongs to one dish, but many dishes carry the same one ("Level gula" on
 * every tea). Quick add offers each distinct group once and copies the one picked onto the new dish.
 */

export interface GroupOptionRow {
  childDishId: string;
  name: string;
  nameEn: string | null;
  priceDelta: number;
  isActive: boolean;
}

export interface GroupRow {
  id: string;
  dishId: string;
  name: string;
  nameEn: string | null;
  minSelect: number;
  maxSelect: number;
  options: GroupOptionRow[];
}

export interface ReusableGroup extends Omit<GroupRow, "dishId"> {
  /** How many menu dishes carry this group. */
  dishCount: number;
}

/** Two groups are the same when name, rule and options (child dish and price, in order) match. */
const signature = (group: GroupRow) =>
  JSON.stringify([
    group.name.trim().toLowerCase(),
    group.minSelect,
    group.maxSelect,
    group.options.map((option) => [option.childDishId, option.priceDelta]),
  ]);

/** One entry per distinct group with at least one option, the most used first, then by name. */
export function reusableGroups(rows: GroupRow[]): ReusableGroup[] {
  const bySignature = new Map<string, ReusableGroup>();
  const dishesOf = new Map<string, Set<string>>();
  for (const row of rows) {
    if (row.options.length === 0) continue;
    const key = signature(row);
    const found = bySignature.get(key);
    if (found) {
      const dishes = dishesOf.get(key)!.add(row.dishId);
      found.dishCount = dishes.size;
      continue;
    }
    const { dishId, ...group } = row;
    bySignature.set(key, { ...group, dishCount: 1 });
    dishesOf.set(key, new Set([dishId]));
  }
  return [...bySignature.values()].sort((a, b) => b.dishCount - a.dishCount || a.name.localeCompare(b.name, "id"));
}
