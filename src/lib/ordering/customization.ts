import type { ModifierGroup, ModifierOption, SelectedModifierOption } from "@/types/ordering";

/*
 * Customizations at every level on the guest page (#364). An option can carry the groups of its own
 * dish, shown under it once picked. The same option or group can sit under two different parents, so
 * a pick is placed by its path: the ids of the options above it, outermost first. The server checks
 * every level again against the menu in the database; this only follows the menu it was sent.
 */

/**
 * The item sheet's picks: the option ids picked in each group, keyed by `groupKey`. An option taken more
 * than once is listed that many times (#447), so a group's count is the list's length, as the server counts.
 */
export type Selections = Record<string, string[]>;

/** One group's key in `Selections`. A level-1 group's key is its id. */
export function groupKey(path: readonly string[], groupId: string): string {
  return path.length ? `${path.join("/")}/${groupId}` : groupId;
}

/** The element id of a group on the item sheet; a level-1 group keeps `modifier-<group id>`. */
export function groupElementId(key: string): string {
  return `modifier-${key.replaceAll("/", "__")}`;
}

export interface ShownGroup {
  group: ModifierGroup;
  /** The options above the group, outermost first. */
  path: string[];
  key: string;
  /** The group's picked options, in menu order. */
  selected: ModifierOption[];
}

/** Every group the guest sees now, in the sheet's order: a group, then the groups under each of its picked options. */
export function shownGroups(groups: readonly ModifierGroup[], selections: Selections, path: readonly string[] = []): ShownGroup[] {
  const shown: ShownGroup[] = [];
  for (const group of groups) {
    const key = groupKey(path, group.id);
    const picked = new Set(selections[key] ?? []);
    const selected = group.modifierOptions.filter((option) => picked.has(option.id));
    shown.push({ group, path: [...path], key, selected });
    for (const option of selected) {
      if (option.modifierGroups?.length) shown.push(...shownGroups(option.modifierGroups, selections, [...path, option.id]));
    }
  }
  return shown;
}

/**
 * Picks or unpicks one option. A group that takes one behaves like a radio set; one that takes several
 * stops at its maximum. Whatever was below an option that is no longer picked is cleared with it.
 * With `clearable`, tapping the picked option of an optional one-pick group picks nothing (UI v2, ORD2-12d).
 */
export function toggleOption(selections: Selections, path: readonly string[], group: ModifierGroup, optionId: string, clearable = false): Selections {
  const key = groupKey(path, group.id);
  const current = selections[key] ?? [];
  let next: string[];
  if (group.maxSelections === 1) next = clearable && group.minSelections === 0 && current.includes(optionId) ? [] : [optionId];
  else if (current.includes(optionId)) next = current.filter((id) => id !== optionId);
  else if (current.length >= group.maxSelections) return selections;
  else next = [...current, optionId];

  const result: Selections = { ...selections, [key]: next };
  for (const removed of current.filter((id) => !next.includes(id))) {
    const below = `${[...path, removed].join("/")}/`;
    for (const k of Object.keys(result)) if (k.startsWith(below)) delete result[k];
  }
  return result;
}

/**
 * Sets how many times a picked option is taken (#447): from 1 up to the option's own maximum and what the
 * group's maximum leaves beside the other picks. Anything outside that leaves the picks as they are;
 * unpicking is the checkbox's job (`toggleOption`).
 */
export function setOptionQty(selections: Selections, path: readonly string[], group: ModifierGroup, optionId: string, qty: number): Selections {
  const key = groupKey(path, group.id);
  const current = selections[key] ?? [];
  const option = group.modifierOptions.find((o) => o.id === optionId);
  if (!option || !current.includes(optionId) || !Number.isInteger(qty)) return selections;
  const others = current.filter((id) => id !== optionId);
  if (qty < 1 || qty > optionMaxQty(option) || others.length + qty > group.maxSelections) return selections;
  if (current.length - others.length === qty) return selections;
  return { ...selections, [key]: [...others, ...Array.from({ length: qty }, () => optionId)] };
}

/** How many times one portion may take an option. */
export function optionMaxQty(option: Pick<ModifierOption, "maxQty">): number {
  return option.maxQty ?? 1;
}

/**
 * The picks a dish's sheet opens with: the options Studio marks "Langsung terpilih" (#447), and the marked
 * options below each of them. A group never starts with more than it takes; a one-pick group takes its first.
 */
export function defaultSelections(groups: readonly ModifierGroup[], path: readonly string[] = []): Selections {
  let result: Selections = {};
  for (const group of groups) {
    const picked = group.modifierOptions.filter((option) => option.isDefault).slice(0, group.maxSelections);
    if (!picked.length) continue;
    result[groupKey(path, group.id)] = picked.map((option) => option.id);
    for (const option of picked) {
      if (option.modifierGroups?.length) result = { ...result, ...defaultSelections(option.modifierGroups, [...path, option.id]) };
    }
  }
  return result;
}

/** How many of a picked option one unit of the dish takes: its own quantity times each parent's (#447). */
export function unitsPerPortion(selected: readonly SelectedModifierOption[], option: SelectedModifierOption): number {
  const quantities = new Map(selected.map((s) => [choiceKey(s), s.quantity ?? 1]));
  const parents = option.parentOptionIds ?? [];
  let units = option.quantity ?? 1;
  for (let i = 1; i <= parents.length; i += 1) units *= quantities.get(parents.slice(0, i).join("/")) ?? 1;
  return units;
}

/** What a line's picks add to one portion's price, each option once per unit it is taken, as the server prices it. */
export function choicesPriceRupiah(selected: readonly SelectedModifierOption[]): number {
  return selected.reduce((total, option) => total + option.priceDeltaRupiah * unitsPerPortion(selected, option), 0);
}

/** A picked option's place in the tree: its parents' ids and its own. */
export function choiceKey(selected: Pick<SelectedModifierOption, "parentOptionIds" | "modifierOptionId">): string {
  return [...(selected.parentOptionIds ?? []), selected.modifierOptionId].join("/");
}

/** The menu's group and option for a picked option, following its parents; null when the menu no longer has it there. */
export function findSelectedOption(
  groups: readonly ModifierGroup[],
  selected: Pick<SelectedModifierOption, "parentOptionIds" | "modifierGroupId" | "modifierOptionId">,
): { group: ModifierGroup; option: ModifierOption } | null {
  let level = groups;
  for (const id of selected.parentOptionIds ?? []) {
    const parent = level.flatMap((group) => group.modifierOptions).find((option) => option.id === id);
    if (!parent) return null;
    level = parent.modifierGroups ?? [];
  }
  const group = level.find((g) => g.id === selected.modifierGroupId);
  const option = group?.modifierOptions.find((o) => o.id === selected.modifierOptionId);
  return group && option ? { group, option } : null;
}

/** The option tree a guest order sends, one per picked option, `options` only where something is picked below. */
export interface SentOption {
  optionId: string;
  qty: number;
  options?: SentOption[];
}

/**
 * The picks as the server takes them: each option under the one it was picked under, with how many one
 * unit of its parent takes. The server prices `qty x parent units`, as `choicesPriceRupiah` adds it up.
 */
export function optionTree(selected: readonly SelectedModifierOption[]): SentOption[] {
  const roots: SentOption[] = [];
  const byKey = new Map<string, SentOption>();
  const parentsFirst = [...selected].sort((a, b) => (a.parentOptionIds?.length ?? 0) - (b.parentOptionIds?.length ?? 0));
  for (const option of parentsFirst) {
    const node: SentOption = { optionId: option.modifierOptionId, qty: option.quantity ?? 1 };
    byKey.set(choiceKey(option), node);
    const parent = option.parentOptionIds?.length ? byKey.get(option.parentOptionIds.join("/")) : undefined;
    // A pick whose parent is missing goes at the top, where the server refuses it rather than the page guessing.
    if (parent) (parent.options ??= []).push(node);
    else roots.push(node);
  }
  return roots;
}

/**
 * A placed order's option names as picks `PickedOptions` can draw: `parents[i]` is the index of the
 * option the i-th one was picked under, null at level 1; `qtys[i]` is how often it was taken (#526). Ids are positions; only the shape matters.
 */
export function placedPicks(names: readonly string[], parents: readonly (number | null)[] | undefined, qtys?: readonly number[]): SelectedModifierOption[] {
  const pathOf = (index: number, seen = new Set<number>()): string[] => {
    const parent = parents?.[index] ?? null;
    if (parent === null || seen.has(parent) || parent < 0 || parent >= names.length) return [];
    seen.add(parent);
    return [...pathOf(parent, seen), String(parent)];
  };
  return names.map((name, index) => {
    const path = pathOf(index);
    return {
      modifierGroupId: "",
      modifierGroupName: "",
      modifierOptionId: String(index),
      modifierOptionName: name,
      priceDeltaRupiah: 0,
      ...(path.length ? { parentOptionIds: path } : {}),
      ...((qtys?.[index] ?? 1) > 1 ? { quantity: qtys![index] } : {}),
    };
  });
}

/** A picked option as the cart and checkout list it, with the options picked under it. */
export interface PickedNode {
  key: string;
  name: string;
  children: PickedNode[];
}

/** The picks of a line as a tree for the cart and checkout; a pick whose parent is missing is listed at the top. */
export function pickedTree(selected: readonly SelectedModifierOption[]): PickedNode[] {
  const roots: PickedNode[] = [];
  const byKey = new Map<string, PickedNode>();
  const parentsFirst = [...selected].sort((a, b) => (a.parentOptionIds?.length ?? 0) - (b.parentOptionIds?.length ?? 0));
  for (const option of parentsFirst) {
    const name = option.quantity && option.quantity > 1 ? `${option.quantity}× ${option.modifierOptionName}` : option.modifierOptionName;
    const node: PickedNode = { key: choiceKey(option), name, children: [] };
    byKey.set(node.key, node);
    const parent = option.parentOptionIds?.length ? byKey.get(option.parentOptionIds.join("/")) : undefined;
    (parent ? parent.children : roots).push(node);
  }
  return roots;
}
