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
  /**
   * The menu dishes an edit to this group reaches: its shared group's items (ADR-056), or the one
   * item of a group that is not shared yet. What the picker counts in "Dipakai di N item".
   */
  dishIds: string[];
  /** Every menu dish that already has this group or one exactly like it, so a picker can leave it out there. */
  presentOn: string[];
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
        option.overrides.map((o) => [o.storeId, o.channel, o.priceDelta]).sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b))),
      ]),
  ]);
}

/**
 * One entry per shared group, and one per distinct group that is not shared yet, the most used
 * first, then by name. A group that is not shared stands for itself only: look-alikes on other items
 * are not linked to it, so they are not counted, and one exactly like a shared group is offered as
 * that shared group. Switched-off options are left out, as on the guest menu, and a group left with
 * nothing to pick (or fewer than it requires) is not offered: copying it would make the new dish
 * sold out from the start.
 */
export function reusableGroups(rows: GroupRow[]): ReusableGroup[] {
  const entries = new Map<string, ReusableGroup>();
  // A signature that belongs to a shared group: an unshared look-alike is offered as that group.
  const sharedBySignature = new Map<string, string>();
  const offerable = rows
    .map((all) => ({ ...all, options: all.options.filter((option) => option.isActive) }))
    .filter((row) => row.options.length > 0 && row.options.length >= row.minSelect);
  // Shared groups first, so a look-alike that is not shared finds the shared group it looks like.
  const ordered = [...offerable.filter((row) => row.sharedGroupId !== null), ...offerable.filter((row) => row.sharedGroupId === null)];
  for (const row of ordered) {
    // The one identity the picker and the save both compare (main's #179 follow-up).
    const shape = groupIdentity(row);
    let key: string;
    if (row.sharedGroupId !== null) {
      key = `shared:${row.sharedGroupId}`;
      if (!sharedBySignature.has(shape)) sharedBySignature.set(shape, key);
    } else {
      key = sharedBySignature.get(shape) ?? `own:${shape}`;
    }
    const found = entries.get(key);
    if (!found) {
      const { id, name, nameEn, minSelect, maxSelect, options } = row;
      entries.set(key, { id, name, nameEn, minSelect, maxSelect, options, dishIds: [row.dishId], presentOn: [row.dishId] });
      continue;
    }
    // Only a member of the same shared group is reached by an edit; a look-alike just has it already.
    if (row.sharedGroupId !== null && !found.dishIds.includes(row.dishId)) found.dishIds.push(row.dishId);
    if (!found.presentOn.includes(row.dishId)) found.presentOn.push(row.dishId);
  }
  return [...entries.values()].sort((a, b) => b.dishIds.length - a.dishIds.length || a.name.localeCompare(b.name, "id"));
}
