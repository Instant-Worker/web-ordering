/*
 * A customization group belongs to one dish, but many dishes carry the same one ("Level gula" on
 * every tea). Quick add offers each distinct group once and copies the one picked onto the new dish.
 */

export interface GroupOptionRow {
  childDishId: string;
  name: string;
  nameEn: string | null;
  priceDelta: number;
  maxQty: number;
  isDefault: boolean;
  /** The option's dish is switched on; guests never see a switched-off one. */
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
  /** The menu dishes that carry this group. */
  dishIds: string[];
}

/** Two groups are the same when name, rule and options (child dish, price, limit and default, in order) match. */
const signature = (group: GroupRow) =>
  JSON.stringify([
    group.name.trim().toLowerCase(),
    group.minSelect,
    group.maxSelect,
    group.options.map((option) => [option.childDishId, option.priceDelta, option.maxQty, option.isDefault]),
  ]);

/**
 * One entry per distinct group, the most used first, then by name. Switched-off options are left out,
 * as on the guest menu, and a group left with nothing to pick (or fewer than it requires) is not
 * offered: copying it would make the new dish sold out from the start.
 */
export function reusableGroups(rows: GroupRow[]): ReusableGroup[] {
  const bySignature = new Map<string, ReusableGroup>();
  for (const all of rows) {
    const row = { ...all, options: all.options.filter((option) => option.isActive) };
    if (row.options.length === 0 || row.options.length < row.minSelect) continue;
    const key = signature(row);
    const { dishId, ...group } = row;
    const found = bySignature.get(key);
    if (!found) bySignature.set(key, { ...group, dishIds: [dishId] });
    else if (!found.dishIds.includes(dishId)) found.dishIds.push(dishId);
  }
  return [...bySignature.values()].sort((a, b) => b.dishIds.length - a.dishIds.length || a.name.localeCompare(b.name, "id"));
}
