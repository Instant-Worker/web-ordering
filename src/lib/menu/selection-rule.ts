/*
 * Customization groups store a plain min/max selection count. Staff set them as two questions
 * instead ("must the guest choose?" and "one or several?"); these helpers translate both ways and
 * say the result in words, the same way in Studio and on the guest menu.
 */
import { GUEST_OPTION_QTY_MAX } from "@/lib/ordering/guest-order";

export const SELECTION_LIMIT = 50;

/**
 * How many units a guest can pick from these options: each option up to its `maxQty` (once when absent),
 * at most `GUEST_OPTION_QTY_MAX`. A group's minimum is met when this reaches it, as the server counts units.
 */
export const pickCapacity = (options: readonly { maxQty?: number }[]): number =>
  options.reduce((sum, option) => sum + Math.min(option.maxQty ?? 1, GUEST_OPTION_QTY_MAX), 0);

/** The option row's "bisa sampai N×": what a guest can take (at most `GUEST_OPTION_QTY_MAX`), so a stored 50 reads 10. Null for once. */
export const takeUpToLabel = (maxQty: number): string | null => {
  const guestMax = Math.min(maxQty, GUEST_OPTION_QTY_MAX);
  return guestMax > 1 ? `bisa sampai ${guestMax}×` : null;
};

export interface SelectionRule {
  /** The guest cannot add the dish without choosing. */
  required: boolean;
  /** More than one option may be picked. */
  multiple: boolean;
  /** With `multiple`, the fewest a guest must pick when the group is required. */
  atLeast: number;
  /** With `multiple`, the most a guest may pick. */
  atMost: number;
}

const clamp = (value: number, low: number, high: number) =>
  Math.min(high, Math.max(low, Math.trunc(Number.isFinite(value) ? value : low)));

/** The two questions, answered from a stored min/max. */
export function ruleFromRange(min: number, max: number): SelectionRule {
  const multiple = max > 1;
  return {
    required: min > 0,
    multiple,
    atLeast: multiple ? Math.max(1, min) : 1,
    atMost: multiple ? max : 2,
  };
}

/** The min/max to store for the answers; out-of-range counts are pulled back in. */
export function rangeFromRule(rule: SelectionRule): { min: number; max: number } {
  if (!rule.multiple) return { min: rule.required ? 1 : 0, max: 1 };
  const max = clamp(rule.atMost, 2, SELECTION_LIMIT);
  return { min: rule.required ? clamp(rule.atLeast, 1, max) : 0, max };
}

/**
 * What is wrong with the counts as typed, in Studio's words, or null when they fit (#449). The editor
 * shows this instead of the browser's own tooltip, and does not save until it is fixed, so "Yang tamu
 * lihat" never describes numbers other than the ones on screen.
 */
export function ruleProblem(rule: SelectionRule): string | null {
  if (!rule.multiple) return null;
  if (!Number.isFinite(rule.atMost) || rule.atMost < 2) return "Paling banyak harus 2 atau lebih. Untuk satu pilihan, pakai “pilih satu”.";
  if (rule.atMost > SELECTION_LIMIT) return `Paling banyak ${SELECTION_LIMIT}.`;
  if (!rule.required) return null;
  if (!Number.isFinite(rule.atLeast) || rule.atLeast < 1) return "Paling sedikit harus 1 atau lebih.";
  if (rule.atLeast > rule.atMost) return "Paling sedikit tidak boleh lebih dari paling banyak.";
  return null;
}

/** How Studio names the rule, in the words of the design: "Wajib pilih satu", "Boleh dilewati, pilih satu", "Boleh pilih beberapa, paling banyak 2". */
export function describeRange(min: number, max: number): string {
  if (min === 0) return max === 1 ? "Boleh dilewati, pilih satu" : `Boleh pilih beberapa, paling banyak ${max}`;
  if (min === 1 && max === 1) return "Wajib pilih satu";
  if (min === max) return `Wajib pilih ${min}`;
  return `Wajib pilih ${min} sampai ${max}`;
}

export interface GuestRuleCopy {
  chooseOne: string;
  chooseExactly: (count: number) => string;
  chooseBetween: (min: number, max: number) => string;
  chooseAtMost: (count: number) => string;
}

/** The line under a group name on the guest menu: what the guest may pick, never whether it is required. */
export function guestRuleHint(min: number, max: number, copy: GuestRuleCopy): string {
  // Kept in step with guestRuleSentence below, which tells staff what this line says.
  if (max === 1) return copy.chooseOne;
  if (min === max) return copy.chooseExactly(max);
  if (min > 0) return copy.chooseBetween(min, max);
  return copy.chooseAtMost(max);
}

export interface PricedGroup {
  minSelect: number;
  maxSelect: number;
  /** `maxQty` is how many times one portion may take the option; absent means once (#447). */
  options: { priceDelta: number; maxQty?: number; /** A switched-off option never reaches the guest; absent counts as on. */ isActive?: boolean }[];
}

/**
 * The cheapest and the dearest a guest can pay for one of the dish, from its base price and the
 * first level of choices: required picks take the cheapest (or dearest) options, and optional picks
 * are added only when they lower (or raise) the price. An option may be taken as often as its `maxQty`
 * says, up to the group's maximum (#526). Choices nested inside an option are left out, so the dearest
 * price is a floor for those menus.
 */
export function priceRange(basePrice: number, groups: readonly PricedGroup[]): { min: number; max: number } {
  let min = basePrice;
  let max = basePrice;
  for (const group of groups) {
    const deltas = group.options.filter((o) => o.isActive !== false).flatMap((o) => Array.from({ length: Math.min(GUEST_OPTION_QTY_MAX, Math.max(1, o.maxQty ?? 1)) }, () => o.priceDelta));
    const take = Math.min(group.maxSelect, deltas.length);
    const must = Math.min(group.minSelect, take);
    const low = [...deltas].sort((a, b) => a - b);
    const high = [...deltas].sort((a, b) => b - a);
    min += low.slice(0, must).reduce((s, d) => s + d, 0) + low.slice(must, take).filter((d) => d < 0).reduce((s, d) => s + d, 0);
    max += high.slice(0, must).reduce((s, d) => s + d, 0) + high.slice(must, take).filter((d) => d > 0).reduce((s, d) => s + d, 0);
  }
  return { min: Math.max(0, min), max: Math.max(0, max) };
}

/**
 * "Yang tamu lihat": the line the guest sees under the group name and its Wajib/Opsional tag, and
 * what that means for ordering, for the Studio rule editor.
 */
export function guestRuleSentence(min: number, max: number, copy: GuestRuleCopy & { required: string; optional: string }): string {
  const hint = guestRuleHint(min, max, copy);
  return min > 0
    ? `“${hint}”, ditandai ${copy.required}. Tamu harus memilih dulu sebelum menambah ke keranjang.`
    : `“${hint}”, ditandai ${copy.optional}. Tamu boleh melewatinya.`;
}
