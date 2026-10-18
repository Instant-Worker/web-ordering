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
  /** Per-store or per-channel prices (option_price_overrides), copied with the option. */
  overrides: { storeId: string | null; channel: string | null; priceDelta: number }[];
}

/** The lowest and highest extra a guest pays for this option across stores and channels. */
export function optionPriceSpan(option: Pick<GroupOptionRow, "priceDelta" | "overrides">): { min: number; max: number } {
  const all = [option.priceDelta, ...option.overrides.map((o) => o.priceDelta)];
  return { min: Math.min(...all), max: Math.max(...all) };
}

/** Copying this group sets a guest price: some option costs extra somewhere. Needs `menu.price`. */
export function groupSetsPrice(group: { options: Pick<GroupOptionRow, "priceDelta" | "overrides">[] }): boolean {
  return group.options.some((option) => {
    const span = optionPriceSpan(option);
    return span.min !== 0 || span.max !== 0;
  });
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

/**
 * What makes two groups the same, for the picker and for the copy alike: name and English name,
 * rule, and the active options in order (dish, price, limit, default, store and channel prices).
 * Switched-off options are left out, as guests never see them. One function, so the picker never
 * offers a group the save then calls a duplicate, or the other way round.
 */
export function groupIdentity(group: Pick<GroupRow, "name" | "nameEn" | "minSelect" | "maxSelect" | "options">): string {
  return JSON.stringify([
    group.name.trim().toLowerCase(),
    group.nameEn?.trim().toLowerCase() || null,
    group.minSelect,
    group.maxSelect,
    group.options
      .filter((option) => option.isActive)
      .map((option) => [
        option.childDishId,
        option.priceDelta,
        option.maxQty,
        option.isDefault,
        option.overrides.map((o) => [o.storeId, o.channel, o.priceDelta]).sort((x, y) => JSON.stringify(x).localeCompare(JSON.stringify(y))),
      ]),
  ]);
}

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
    const key = groupIdentity(row);
    const { dishId, ...group } = row;
    const found = bySignature.get(key);
    if (!found) bySignature.set(key, { ...group, dishIds: [dishId] });
    else if (!found.dishIds.includes(dishId)) found.dishIds.push(dishId);
  }
  return [...bySignature.values()].sort((a, b) => b.dishIds.length - a.dishIds.length || a.name.localeCompare(b.name, "id"));
}
