/*
 * A customization group belongs to one dish, but many dishes carry the same one ("Level gula" on
 * every tea). Quick add offers each distinct group once and puts a shared copy of the one picked on
 * the new dish (ADR-056).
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
  /** Rows kept the same by Studio (ADR-056); null for a group on one item only. */
  sharedGroupId: string | null;
  name: string;
  nameEn: string | null;
  minSelect: number;
  maxSelect: number;
  options: GroupOptionRow[];
}

export interface ReusableGroup extends Omit<GroupRow, "dishId" | "sharedGroupId"> {
  /** The menu dishes that carry this group. */
  dishIds: string[];
}

/**
 * Two groups are the same when everything a copy carries matches: name and English name, rule, and
 * options in order (dish, price, limit, default, store and channel prices).
 */
const signature = (group: GroupRow) =>
  JSON.stringify([
    group.name.trim().toLowerCase(),
    group.nameEn?.trim().toLowerCase() ?? null,
    group.minSelect,
    group.maxSelect,
    group.options.map((option) => [
      option.childDishId,
      option.priceDelta,
      option.maxQty,
      option.isDefault,
      option.overrides.map((o) => [o.storeId, o.channel, o.priceDelta]).sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b))),
    ]),
  ]);

/**
 * One entry per distinct group, the most used first, then by name. Switched-off options are left out,
 * as on the guest menu, and a group left with nothing to pick (or fewer than it requires) is not
 * offered: copying it would make the new dish sold out from the start.
 */
export function reusableGroups(rows: GroupRow[]): ReusableGroup[] {
  // Shared copies are kept the same, so they share a signature too. A shared group stands for its
  // entry, so picking it joins that shared group instead of starting a second one.
  const bySignature = new Map<string, { group: ReusableGroup; shared: boolean }>();
  for (const all of rows) {
    const row = { ...all, options: all.options.filter((option) => option.isActive) };
    if (row.options.length === 0 || row.options.length < row.minSelect) continue;
    const key = signature(row);
    const { id, name, nameEn, minSelect, maxSelect, options } = row;
    const found = bySignature.get(key);
    if (!found) {
      bySignature.set(key, { group: { id, name, nameEn, minSelect, maxSelect, options, dishIds: [row.dishId] }, shared: row.sharedGroupId !== null });
      continue;
    }
    if (!found.group.dishIds.includes(row.dishId)) found.group.dishIds.push(row.dishId);
    if (!found.shared && row.sharedGroupId !== null) {
      found.group.id = id;
      found.shared = true;
    }
  }
  return [...bySignature.values()]
    .map((entry) => entry.group)
    .sort((a, b) => b.dishIds.length - a.dishIds.length || a.name.localeCompare(b.name, "id"));
}
