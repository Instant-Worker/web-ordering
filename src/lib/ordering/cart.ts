import type {
  AmountRange,
  CartLine,
  MenuItem,
  MenuSnapshot,
  PaymentChannel,
  SelectedModifierOption,
} from "@/types/ordering";
import { choiceKey, choicesPriceRupiah, findSelectedOption, groupKey, shownGroups, type Selections } from "./customization";

export function formatIdr(amountRupiah: number): string {
  if (!Number.isInteger(amountRupiah)) {
    throw new Error("IDR amounts must be integer rupiah");
  }

  return new Intl.NumberFormat("id-ID", {
    style: "currency",
    currency: "IDR",
    maximumFractionDigits: 0,
  })
    .format(amountRupiah)
    .replace(/\s/g, "");
}

/** Error messages in the guest's language; `OrderingCopy` provides them. */
export interface SelectionMessages {
  chooseExactly: (count: number) => string;
  chooseAtLeast: (count: number) => string;
  chooseAtMost: (count: number) => string;
}

/**
 * What is missing or too much in each group the guest can see, keyed by `groupKey`: every level-1 group
 * and the groups under each picked option. The server checks the same rules against the database.
 */
export function validateModifierSelections(
  menuItem: MenuItem,
  selectionsByGroup: Selections,
  messages: SelectionMessages,
): Record<string, string> {
  const errors: Record<string, string> = {};

  for (const { group: modifierGroup, key } of shownGroups(menuItem.modifierGroups, selectionsByGroup)) {
    // An option taken twice counts twice, as the server counts it (#447).
    const count = selectionsByGroup[key]?.length ?? 0;
    if (count < modifierGroup.minSelections) {
      errors[key] =
        modifierGroup.minSelections === modifierGroup.maxSelections
          ? messages.chooseExactly(modifierGroup.minSelections)
          : messages.chooseAtLeast(modifierGroup.minSelections);
    } else if (count > modifierGroup.maxSelections) {
      errors[key] = messages.chooseAtMost(modifierGroup.maxSelections);
    }
  }

  return errors;
}

/** A cart line's picks back as the item sheet keeps them: an option taken twice is listed twice (#447). */
export function selectionsOfLine(selected: readonly SelectedModifierOption[]): Selections {
  const selections: Selections = {};
  for (const option of selected) {
    const key = groupKey(option.parentOptionIds ?? [], option.modifierGroupId);
    (selections[key] ??= []).push(...Array.from({ length: option.quantity ?? 1 }, () => option.modifierOptionId));
  }
  return selections;
}

/**
 * Whether a saved line still satisfies the item's groups as the menu has them now: nothing short of a
 * group's minimum and nothing beyond its maximum, at every level the guest can see (#526).
 */
export function lineMeetsGroupRules(menuItem: MenuItem, selected: readonly SelectedModifierOption[]): boolean {
  const noText = () => "";
  const errors = validateModifierSelections(menuItem, selectionsOfLine(selected), { chooseExactly: noText, chooseAtLeast: noText, chooseAtMost: noText });
  return Object.keys(errors).length === 0;
}

/** The picked options at every level, parents before the options under them. */
export function resolveSelectedModifierOptions(
  menuItem: MenuItem,
  selectionsByGroup: Selections,
): SelectedModifierOption[] {
  return shownGroups(menuItem.modifierGroups, selectionsByGroup).flatMap(({ group, path, key, selected }) =>
    selected.map((modifierOption) => {
      const quantity = (selectionsByGroup[key] ?? []).filter((id) => id === modifierOption.id).length;
      return {
        modifierGroupId: group.id,
        modifierGroupName: group.name,
        modifierOptionId: modifierOption.id,
        modifierOptionName: modifierOption.name,
        priceDeltaRupiah: modifierOption.priceDeltaRupiah,
        ...(path.length ? { parentOptionIds: path } : {}),
        ...(quantity > 1 ? { quantity } : {}),
      };
    }),
  );
}

export function getCartLineUnitPrice(line: Pick<CartLine, "basePriceRupiah" | "selectedModifierOptions">): number {
  return line.basePriceRupiah + choicesPriceRupiah(line.selectedModifierOptions);
}

export function getCartLineTotal(line: CartLine): number {
  return getCartLineUnitPrice(line) * line.quantity;
}

export function getCartTotal(lines: CartLine[]): number {
  return lines.reduce((total, line) => total + getCartLineTotal(line), 0);
}

export function getCartQuantity(lines: CartLine[]): number {
  return lines.reduce((total, line) => total + line.quantity, 0);
}

function sameChoices(a: CartLine, b: Omit<CartLine, "id">): boolean {
  if (a.menuItemId !== b.menuItemId || a.note !== b.note) return false;
  // 2x Boba and 1x Boba are different lines (#447).
  const pickKey = (option: SelectedModifierOption) => `${choiceKey(option)}x${option.quantity ?? 1}`;
  const aIds = a.selectedModifierOptions.map(pickKey).sort();
  const bIds = b.selectedModifierOptions.map(pickKey).sort();
  return aIds.length === bIds.length && aIds.every((id, index) => id === bIds[index]);
}

/**
 * Adds a line to the cart, or raises the quantity of an existing line with the
 * same dish, choices and note so the cart does not list the same thing twice.
 * A line that would take the dish past the store's maximum is refused whole, never trimmed (#216).
 */
export function mergeCartLine(
  lines: CartLine[],
  line: Omit<CartLine, "id">,
  createId: () => string,
  maxQty?: number,
): CartLine[] {
  if (exceedsMaxQty(lines, line, maxQty)) return lines;
  const match = lines.find((existing) => sameChoices(existing, line));
  if (!match) return [...lines, { ...line, id: createId() }];
  return lines.map((existing) => (existing.id === match.id ? { ...existing, quantity: existing.quantity + line.quantity } : existing));
}

/**
 * How many of one dish the cart holds across all its lines, whatever their choices or note: the store's
 * "Jumlah maksimal per item" counts the dish, not the line (#216). `exceptLineId` leaves one line out.
 */
export function dishQuantity(lines: CartLine[], menuItemId: string, exceptLineId?: string): number {
  return lines.reduce((sum, line) => (line.menuItemId === menuItemId && line.id !== exceptLineId ? sum + line.quantity : sum), 0);
}

/** How many more of a dish the cart can take under the store's maximum; Infinity without one. */
export function dishRoom(lines: CartLine[], menuItemId: string, maxQty: number | undefined, exceptLineId?: string): number {
  return maxQty === undefined ? Infinity : Math.max(0, maxQty - dishQuantity(lines, menuItemId, exceptLineId));
}

/**
 * Every dish the cart holds more of than the store's maximum, once each, e.g. a cart saved before the
 * store lowered it. The page names them all when the cart comes back and in the cart; it never trims (#272).
 */
export function dishesOverLimit(lines: CartLine[], maxQty: number | undefined): { menuItemId: string; name: string; quantity: number }[] {
  if (maxQty === undefined) return [];
  const over: { menuItemId: string; name: string; quantity: number }[] = [];
  for (const line of lines) {
    if (over.some((dish) => dish.menuItemId === line.menuItemId)) continue;
    const quantity = dishQuantity(lines, line.menuItemId);
    if (quantity > maxQty) over.push({ menuItemId: line.menuItemId, name: line.menuItemName, quantity });
  }
  return over;
}

/**
 * What the page says about an add under the store's maximum: the refusal when it would pass it, and
 * nothing when it fits, filling the room exactly included; the disabled "+" says that part (#267).
 */
export function refusedAddNotice(
  lines: CartLine[],
  line: Omit<CartLine, "id">,
  maxQty: number | undefined,
  copy: { qtyLimit: (max: number, dish: string) => string },
): string | null {
  return maxQty !== undefined && exceedsMaxQty(lines, line, maxQty) ? copy.qtyLimit(maxQty, line.menuItemName) : null;
}

/** True when adding `line` would take its dish past the store's maximum, so the add is refused. */
export function exceedsMaxQty(lines: CartLine[], line: Omit<CartLine, "id">, maxQty: number | undefined): boolean {
  return line.quantity > dishRoom(lines, line.menuItemId, maxQty);
}

/**
 * Sets one line's quantity; below 1 removes it. A rise that would take the dish past the store's
 * maximum leaves the cart as it is: the page disables "+" there, so this only guards a stale tap.
 */
export function setLineQuantity(lines: CartLine[], lineId: string, quantity: number, maxQty: number | undefined): CartLine[] {
  const line = lines.find((existing) => existing.id === lineId);
  if (!line) return lines;
  if (quantity < 1) return lines.filter((existing) => existing.id !== lineId);
  if (quantity > line.quantity && quantity > dishRoom(lines, line.menuItemId, maxQty, lineId)) return lines;
  return lines.map((existing) => (existing.id === lineId ? { ...existing, quantity } : existing));
}

/**
 * Changes one line's note from the cart (#367), trimmed. When the new note makes the line the same as
 * another one (same dish, choices and note), the two become one line, as adding it again would; the
 * dish's total quantity does not change, so the store's maximum per dish is not touched.
 */
export function setLineNote(lines: CartLine[], lineId: string, note: string): CartLine[] {
  const line = lines.find((existing) => existing.id === lineId);
  if (!line) return lines;
  const changed = { ...line, note: note.trim() };
  if (changed.note === line.note) return lines;
  const twin = noteTwin(lines, lineId, changed.note);
  if (!twin) return lines.map((existing) => (existing.id === lineId ? changed : existing));
  return lines
    .filter((existing) => existing.id !== lineId)
    .map((existing) => (existing.id === twin.id ? { ...existing, quantity: existing.quantity + line.quantity } : existing));
}

/**
 * Replaces one line's choices from the cart (UI v2 "Ubah pilihan", ORD2-12e); quantity and note stay. A line
 * that becomes the same as another one (same dish, choices and note) joins it, as adding it again would;
 * the dish's total quantity does not change, so the store's maximum per dish is not touched.
 */
export function setLineChoices(lines: CartLine[], lineId: string, selected: SelectedModifierOption[]): CartLine[] {
  const line = lines.find((existing) => existing.id === lineId);
  if (!line) return lines;
  const changed = { ...line, selectedModifierOptions: selected };
  if (sameChoices(line, changed)) return lines;
  const twin = choicesTwin(lines, lineId, selected);
  if (!twin) return lines.map((existing) => (existing.id === lineId ? changed : existing));
  return lines
    .filter((existing) => existing.id !== lineId)
    .map((existing) => (existing.id === twin.id ? { ...existing, quantity: existing.quantity + line.quantity } : existing));
}

/** The other line that `setLineChoices(lines, lineId, selected)` would merge the line into, if any. */
export function choicesTwin(lines: readonly CartLine[], lineId: string, selected: SelectedModifierOption[]): CartLine | undefined {
  const line = lines.find((existing) => existing.id === lineId);
  if (!line) return undefined;
  const changed = { ...line, selectedModifierOptions: selected };
  return lines.find((existing) => existing.id !== lineId && sameChoices(existing, changed));
}

/** The other line that `setLineNote(lines, lineId, note)` would merge the line into, if any. */
export function noteTwin(lines: readonly CartLine[], lineId: string, note: string): CartLine | undefined {
  const line = lines.find((existing) => existing.id === lineId);
  if (!line) return undefined;
  const changed = { ...line, note: note.trim() };
  return lines.find((existing) => existing.id !== lineId && sameChoices(existing, changed));
}

/** The line a quick "+" or "−" on the menu acts on: the dish with no choices and no note. */
export function findPlainLine(lines: CartLine[], menuItemId: string): CartLine | undefined {
  return lines.find(
    (line) => line.menuItemId === menuItemId && !line.selectedModifierOptions.length && !line.note,
  );
}

export function getMenuItemQuantity(lines: CartLine[], menuItemId: string): number {
  return lines.reduce((total, line) => (line.menuItemId === menuItemId ? total + line.quantity : total), 0);
}

/**
 * The cart priced from another menu, such as the takeaway menu after the guest switches from dine in.
 * A line whose dish or option is not on that menu keeps its price; checkout's server quote refuses it.
 */
export function repriceCartLines(lines: CartLine[], menu: MenuSnapshot): CartLine[] {
  const items = new Map(menu.menuItems.map((item) => [item.id, item]));
  return lines.map((line) => {
    const item = items.get(line.menuItemId);
    if (!item) return line;
    return {
      ...line,
      menuSnapshotId: menu.id,
      basePriceRupiah: item.priceRupiah,
      selectedModifierOptions: line.selectedModifierOptions.map((selected) => ({
        ...selected,
        priceDeltaRupiah: findSelectedOption(item.modifierGroups, selected)?.option.priceDeltaRupiah ?? selected.priceDeltaRupiah,
      })),
    };
  });
}

/** Whether a total in rupiah fits a payment channel's range. */
export function amountInRange(range: AmountRange | undefined, amount: number): boolean {
  if (!range) return true;
  return (range.min === null || amount >= range.min) && (range.max === null || amount <= range.max);
}

/**
 * The channels left out of checkout only because the total is outside their range, as one line ("Virtual Account (minimal Rp10.000)"),
 * so the guest sees what to change instead of a method that is simply missing. A channel with a method that takes the total is not listed.
 */
export function limitItems(
  all: readonly PaymentChannel[],
  limits: Partial<Record<PaymentChannel, AmountRange[]>> | undefined,
  total: number,
  shown: readonly PaymentChannel[],
  title: (channel: PaymentChannel) => string,
  item: (title: string, side: "min" | "max", amount: string) => string,
): string {
  const lines: string[] = [];
  for (const channel of all) {
    const ranges = limits?.[channel];
    if (shown.includes(channel) || !ranges?.length) continue;
    const mins = ranges.map((r) => r.min);
    const maxes = ranges.map((r) => r.max);
    if (mins.every((m) => m !== null && total < m)) lines.push(item(title(channel), "min", formatIdr(Math.min(...(mins as number[])))));
    else if (maxes.every((m) => m !== null && total > m)) lines.push(item(title(channel), "max", formatIdr(Math.max(...(maxes as number[])))));
  }
  return lines.join(", ");
}
