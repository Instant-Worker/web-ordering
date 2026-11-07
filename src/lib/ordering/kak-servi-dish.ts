import { deepestLevel } from "@/lib/ordering/customization-v2";
import type { MenuItem, SelectedModifierOption } from "@/types/ordering";

/** Kak Servi's chat shows choices up to this level; a dish with deeper groups is chosen on the menu (ROB-03b). */
export const KAK_SERVI_MAX_LEVELS = 3;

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
