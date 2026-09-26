import type {
  CartLine,
  MenuItem,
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

export function validateModifierSelections(
  menuItem: MenuItem,
  selectionsByGroup: Record<string, string[]>,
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
        modifierGroup.minSelections === 1
          ? "Choose 1 option"
          : `Choose at least ${modifierGroup.minSelections} options`;
    } else if (uniqueSelections.length > modifierGroup.maxSelections) {
      errors[modifierGroup.id] =
        modifierGroup.maxSelections === 1
          ? "Choose no more than 1 option"
          : `Choose no more than ${modifierGroup.maxSelections} options`;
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
): CartLine[] {
  const match = lines.find((existing) => sameChoices(existing, line));
  if (!match) return [...lines, { ...line, id: createId() }];
  return lines.map((existing) =>
    existing.id === match.id ? { ...existing, quantity: existing.quantity + line.quantity } : existing,
  );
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
