import { groupKey, shownGroups, type Selections } from "@/lib/ordering/customization";
import type { ModifierGroup, ModifierOption, SelectedModifierOption } from "@/types/ordering";

/*
 * What the customization sheet of UI v2 (ORD2-12d) works out before it draws. The picks stay the
 * `Selections` of customization.ts, and the server still checks every rule against the menu; nothing
 * here decides what an order may hold.
 */

/** The deepest level drawn on the sheet itself: levels 1 and 2 as folds, level 3 inline. Deeper levels are steps. */
export const SHEET_LEVELS = 3;

/** How a group's options are drawn: all with a photo as tiles, some as rows with a small photo slot, none as plain rows. */
type OptionLayout = "tiles" | "rows-photo" | "rows";

export function optionLayout(group: Pick<ModifierGroup, "modifierOptions">): OptionLayout {
  const withPhoto = group.modifierOptions.filter((option) => option.images?.[0]).length;
  if (withPhoto === 0) return "rows";
  return withPhoto === group.modifierOptions.length ? "tiles" : "rows-photo";
}

/** The letter that stands in for a photo an option does not have. */
export function initialOf(name: string): string {
  const first = Array.from(name.trim())[0];
  return first ? first.toLocaleUpperCase() : "?";
}

/** How the groups under a picked option at `level` are drawn: a fold (level 2), inline (level 3) or a step (4 and deeper). */
type ChildMode = "fold" | "inline" | "step";

export function childMode(childLevel: number): ChildMode {
  return childLevel >= SHEET_LEVELS + 1 ? "step" : childLevel === 2 ? "fold" : "inline";
}

/** The deepest group level in `groups`, counting `level` for the first. 0 when there are none. */
export function deepestLevel(groups: readonly ModifierGroup[], level = 1): number {
  let deepest = 0;
  for (const group of groups) {
    deepest = Math.max(deepest, level);
    for (const option of group.modifierOptions) {
      if (option.modifierGroups?.length) deepest = Math.max(deepest, deepestLevel(option.modifierGroups, level + 1));
    }
  }
  return deepest;
}

/** The options along a path of option ids, outermost first; null when the menu no longer has one of them. */
export function optionsAlong(groups: readonly ModifierGroup[], path: readonly string[]): ModifierOption[] | null {
  const found: ModifierOption[] = [];
  let level = groups;
  for (const id of path) {
    const option = level.flatMap((group) => group.modifierOptions).find((candidate) => candidate.id === id);
    if (!option) return null;
    found.push(option);
    level = option.modifierGroups ?? [];
  }
  return found;
}

/**
 * "Langkah n dari m" counts the sheet as step 1, so the first step (the groups of level 4) is step 2.
 * `stepDepth` is the length of the step's path; `m` follows the deepest level below the option it opens.
 */
export function stepPosition(root: ModifierOption, stepDepth: number): { n: number; of: number } {
  const n = stepDepth - SHEET_LEVELS + 2;
  const deepest = root.modifierGroups?.length ? deepestLevel(root.modifierGroups, stepDepth + 1) : stepDepth;
  return { n, of: Math.max(n, deepest - SHEET_LEVELS + 1) };
}

/** Units picked in a group: an option taken twice counts twice, as the server counts it. */
export function unitsIn(selections: Selections, key: string): number {
  return selections[key]?.length ?? 0;
}

/** The first group, in the sheet's order, that still needs picks, and how many. Null when every shown group is complete. */
export function firstShortfall(
  groups: readonly ModifierGroup[],
  selections: Selections,
  from: readonly string[] = [],
): { key: string; path: string[]; group: ModifierGroup; need: number } | null {
  for (const { group, key, path } of shownGroups(groups, selections, from)) {
    const need = group.minSelections - unitsIn(selections, key);
    if (need > 0) return { key, path, group, need };
  }
  return null;
}

/** The step (path of option ids) a group at `path` is drawn in: its own path from level 4 on, otherwise the sheet (empty). */
export function stepOfGroup(path: readonly string[]): string[] {
  return path.length >= SHEET_LEVELS ? [...path] : [];
}

/** The names picked directly under an option, for the summary on its step row. */
export function pickedBelow(option: ModifierOption, selections: Selections, path: readonly string[]): string[] {
  const names: string[] = [];
  for (const group of option.modifierGroups ?? []) {
    const picked = selections[groupKey([...path, option.id], group.id)] ?? [];
    for (const id of new Set(picked)) {
      const found = group.modifierOptions.find((candidate) => candidate.id === id);
      if (!found) continue;
      const count = picked.filter((pick) => pick === id).length;
      names.push(count > 1 ? `${count}× ${found.name}` : found.name);
    }
  }
  return names;
}

/** One group of a cart line's picks for the v2 cart: "Topping › Boba ×2, Jelly", indented by its level. */
export interface ChoiceRow {
  key: string;
  /** 0 for a group on the dish itself, 1 for a group under a picked option, and so on. */
  depth: number;
  group: string;
  options: string[];
}

/**
 * A line's picks as one row per group, in the order the guest picked them (parents before the groups under
 * them, as `resolveSelectedModifierOptions` lists them). An option taken more than once reads "Boba ×2".
 */
export function choiceRows(selected: readonly SelectedModifierOption[]): ChoiceRow[] {
  const rows = new Map<string, ChoiceRow>();
  for (const option of selected) {
    const parents = option.parentOptionIds ?? [];
    const key = groupKey(parents, option.modifierGroupId);
    const row = rows.get(key) ?? { key, depth: parents.length, group: option.modifierGroupName, options: [] };
    row.options.push(option.quantity && option.quantity > 1 ? `${option.modifierOptionName} ×${option.quantity}` : option.modifierOptionName);
    rows.set(key, row);
  }
  return [...rows.values()];
}
