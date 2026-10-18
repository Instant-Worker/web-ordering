import type {
  AmountRange,
  CartLine,
  MenuItem,
  MenuSnapshot,
  SelectedModifierOption,
} from "@/types/ordering";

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

export function validateModifierSelections(
  menuItem: MenuItem,
  selectionsByGroup: Record<string, string[]>,
  messages: SelectionMessages,
): Record<string, string> {
  const errors: Record<string, string> = {};

  for (const modifierGroup of menuItem.modifierGroups) {
    const selectedIds = selectionsByGroup[modifierGroup.id] ?? [];
    const validOptionIds = new Set(
      modifierGroup.modifierOptions.map((modifierOption) => modifierOption.id),
    );
    const uniqueSelections = [...new Set(selectedIds)].filter((id) => validOptionIds.has(id));

    if (uniqueSelections.length < modifierGroup.minSelections) {
      errors[modifierGroup.id] =
        modifierGroup.minSelections === modifierGroup.maxSelections
          ? messages.chooseExactly(modifierGroup.minSelections)
          : messages.chooseAtLeast(modifierGroup.minSelections);
    } else if (uniqueSelections.length > modifierGroup.maxSelections) {
      errors[modifierGroup.id] = messages.chooseAtMost(modifierGroup.maxSelections);
    }
  }

  return errors;
}

export function resolveSelectedModifierOptions(
  menuItem: MenuItem,
  selectionsByGroup: Record<string, string[]>,
): SelectedModifierOption[] {
  return menuItem.modifierGroups.flatMap((modifierGroup) => {
    const selectedIds = new Set(selectionsByGroup[modifierGroup.id] ?? []);

    return modifierGroup.modifierOptions
      .filter((modifierOption) => selectedIds.has(modifierOption.id))
      .map((modifierOption) => ({
        modifierGroupId: modifierGroup.id,
        modifierGroupName: modifierGroup.name,
        modifierOptionId: modifierOption.id,
        modifierOptionName: modifierOption.name,
        priceDeltaRupiah: modifierOption.priceDeltaRupiah,
      }));
  });
}

export function getCartLineUnitPrice(line: CartLine): number {
  return (
    line.basePriceRupiah +
    line.selectedModifierOptions.reduce(
      (total, modifierOption) => total + modifierOption.priceDeltaRupiah,
      0,
    )
  );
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
  const aIds = a.selectedModifierOptions.map((option) => option.modifierOptionId).sort();
  const bIds = b.selectedModifierOptions.map((option) => option.modifierOptionId).sort();
  return aIds.length === bIds.length && aIds.every((id, index) => id === bIds[index]);
}

/**
 * Adds a line to the cart, or raises the quantity of an existing line with the
 * same dish, choices and note so the cart does not list the same thing twice.
 */
export function mergeCartLine(
  lines: CartLine[],
  line: Omit<CartLine, "id">,
  createId: () => string,
  maxQty?: number,
): CartLine[] {
  const match = lines.find((existing) => sameChoices(existing, line));
  if (!match) return [...lines, { ...line, quantity: capQuantity(line.quantity, maxQty), id: createId() }];
  return lines.map((existing) =>
    existing.id === match.id ? { ...existing, quantity: capQuantity(existing.quantity + line.quantity, maxQty) } : existing,
  );
}

/** True when adding `line` would take its cart line past the store's maximum, so it will be capped. */
export function exceedsMaxQty(lines: CartLine[], line: Omit<CartLine, "id">, maxQty: number | undefined): boolean {
  if (maxQty === undefined) return false;
  const match = lines.find((existing) => sameChoices(existing, line));
  return (match?.quantity ?? 0) + line.quantity > maxQty;
}

/** A line's quantity held to the store's "Jumlah maksimal per dish"; the server refuses more (#216). */
export function capQuantity(quantity: number, maxQty: number | undefined): number {
  return maxQty === undefined ? quantity : Math.min(quantity, maxQty);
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
    const options = new Map(
      item.modifierGroups.flatMap((group) => group.modifierOptions.map((option) => [option.id, option.priceDeltaRupiah] as const)),
    );
    return {
      ...line,
      menuSnapshotId: menu.id,
      basePriceRupiah: item.priceRupiah,
      selectedModifierOptions: line.selectedModifierOptions.map((selected) => ({
        ...selected,
        priceDeltaRupiah: options.get(selected.modifierOptionId) ?? selected.priceDeltaRupiah,
      })),
    };
  });
}

/** Whether a total in rupiah fits a payment channel's range. */
export function amountInRange(range: AmountRange | undefined, amount: number): boolean {
  if (!range) return true;
  return (range.min === null || amount >= range.min) && (range.max === null || amount <= range.max);
}
