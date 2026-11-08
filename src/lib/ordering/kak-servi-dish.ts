import { defaultSelections, groupKey, setOptionQty, toggleOption, type Selections } from "@/lib/ordering/customization";
import { deepestLevel } from "@/lib/ordering/customization-v2";
import type { MenuItem, ModifierGroup, SelectedModifierOption } from "@/types/ordering";

/** Kak Servi's chat shows choices up to this level; a dish with deeper groups is chosen on the menu (ROB-03b). */
const KAK_SERVI_MAX_LEVELS = 3;

/** True when the dish cannot be added before the guest picks something. */
export function hasRequiredChoice(item: MenuItem): boolean {
  return item.modifierGroups.some((group) => group.minSelections > 0);
}

export function isTooDeepForChat(item: MenuItem): boolean {
  return deepestLevel(item.modifierGroups) > KAK_SERVI_MAX_LEVELS;
}

/**
 * The lowest price the required level-1 choices allow, read from the menu: the dish price plus the cheapest
 * way to fill each required group. `from` is true when the price can end up higher (an option costs more,
 * or a required choice opens groups of its own), so the card says "mulai dari" only when that is true.
 * Deeper required groups are not summed, so this is a floor, never a quote; the sheet shows the real total.
 */
export function startingPrice(item: MenuItem): { priceRupiah: number; from: boolean } {
  let price = item.priceRupiah;
  let from = false;
  for (const group of item.modifierGroups) {
    if (group.minSelections <= 0) continue;
    const deltas = group.modifierOptions.map((option) => option.priceDeltaRupiah).sort((a, b) => a - b);
    price += deltas.slice(0, group.minSelections).reduce((sum, delta) => sum + delta, 0);
    if (deltas.length > group.minSelections && deltas.at(-1)! > deltas[0]) from = true;
    if (group.modifierOptions.some((option) => option.modifierGroups?.length)) from = true;
  }
  return { priceRupiah: price, from };
}

/** The names of the picked options, outermost first, with a count where an option is taken more than once. */
export function pickedNames(selected: readonly SelectedModifierOption[]): string[] {
  return [...selected]
    .sort((a, b) => (a.parentOptionIds?.length ?? 0) - (b.parentOptionIds?.length ?? 0))
    .map((option) => ((option.quantity ?? 1) > 1 ? `${option.modifierOptionName} ×${option.quantity}` : option.modifierOptionName));
}

/** A stable key for the picks of a cart line, to find it again after the cart merged or reordered lines. */
export function choicesKey(selected: readonly SelectedModifierOption[]): string {
  return selected
    .map((option) => `${option.parentOptionIds?.join("/") ?? ""}>${option.modifierGroupId}:${option.modifierOptionId}x${option.quantity ?? 1}`)
    .sort()
    .join("|");
}

/** What the sheet opens with when the guest wrote it in the chat (#1106): the quantity and the options named, as ids of the menu. */
export interface SheetStart {
  quantity: number;
  options: { optionId: string; qty: number }[];
  /** The guest's own words for the line, shown in the note field to keep or change (#1114). */
  note?: string;
}

/**
 * The picks a Kak Servi sheet opens with: the store's "Langsung terpilih" options, then the options the guest named on top (a named
 * option replaces the default of a one-pick group). An id the page's menu does not have, or a group already full, is left for the guest to pick.
 */
export function startSelections(groups: readonly ModifierGroup[], options: SheetStart["options"]): Selections {
  let selections = defaultSelections(groups);
  const wanted = new Map(options.map((option) => [option.optionId, option.qty]));
  const visit = (level: readonly ModifierGroup[], path: readonly string[]) => {
    for (const group of level) {
      for (const option of group.modifierOptions) {
        const qty = wanted.get(option.id);
        if (qty === undefined) continue;
        const key = groupKey(path, group.id);
        if (!(selections[key] ?? []).includes(option.id)) selections = toggleOption(selections, path, group, option.id);
        if (!(selections[key] ?? []).includes(option.id)) continue;
        if (qty > 1) selections = setOptionQty(selections, path, group, option.id, qty);
        if (option.modifierGroups?.length) visit(option.modifierGroups, [...path, option.id]);
      }
    }
  };
  visit(groups, []);
  return selections;
}
