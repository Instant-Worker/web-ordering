import type { CartLine, MenuItem, MenuSnapshot, ModifierGroup, SelectedModifierOption } from "@/types/ordering";
import { lineMeetsGroupRules } from "./cart";
import { optionMaxQty, type SentOption } from "./customization";
import { GUEST_ITEM_NOTE_MAX } from "./guest-order";

/*
 * "Pesan lagi" (ORD2-23): a placed order's dishes put back in the cart. The server says what the old
 * order held, by id (`reorderLines`); the page sets that against the menu it has now (`rebuildReorder`),
 * so price and availability are today's. A cart is not a reservation: checkout prices it again.
 */

/** One dish of an old order, as the guest sent it: ids and quantities only, no price. */
export interface ReorderLine {
  dishId: string;
  name: string;
  qty: number;
  note: string | null;
  options: SentOption[];
}

export interface ReorderRow {
  id: string;
  parent_order_item_id: string | null;
  dish_id: string;
  customization_option_id: string | null;
  qty: number;
  note: string | null;
  name_snapshot: string;
}

/** The saved rows of a non-voided order as the dishes and picks the guest sent. An option row's qty is per order; this makes it per unit of its parent. */
export function reorderLines(rows: readonly ReorderRow[]): ReorderLine[] {
  const children = new Map<string, ReorderRow[]>();
  for (const row of rows) {
    if (row.parent_order_item_id) children.set(row.parent_order_item_id, [...(children.get(row.parent_order_item_id) ?? []), row]);
  }
  const picks = (parent: ReorderRow): SentOption[] =>
    (children.get(parent.id) ?? [])
      .filter((row) => row.customization_option_id !== null)
      .map((row) => {
        const nested = picks(row);
        return { optionId: row.customization_option_id!, qty: Math.max(1, Math.round(row.qty / Math.max(parent.qty, 1))), ...(nested.length ? { options: nested } : {}) };
      });
  return rows
    .filter((row) => row.parent_order_item_id === null)
    .map((row) => ({ dishId: row.dish_id, name: row.name_snapshot, qty: row.qty, note: row.note, options: picks(row) }));
}

/** Why a dish did not go back in the cart: off the menu, sold out, its choices changed, or past the store's limit per dish. */
export type ReorderSkip = "gone" | "soldout" | "changed" | "limit";

export interface Rebuilt {
  lines: Omit<CartLine, "id">[];
  skipped: { name: string; why: ReorderSkip }[];
}

/** The old picks as cart picks on today's menu; null when an option is gone from where it was or is taken more often than allowed now. */
function currentPicks(groups: readonly ModifierGroup[], sent: readonly SentOption[], path: readonly string[]): SelectedModifierOption[] | null {
  const picked: SelectedModifierOption[] = [];
  for (const pick of sent) {
    const group = groups.find((g) => g.modifierOptions.some((o) => o.id === pick.optionId));
    const option = group?.modifierOptions.find((o) => o.id === pick.optionId);
    if (!group || !option || pick.qty > optionMaxQty(option)) return null;
    picked.push({
      modifierGroupId: group.id,
      modifierGroupName: group.name,
      modifierOptionId: option.id,
      modifierOptionName: option.name,
      priceDeltaRupiah: option.priceDeltaRupiah,
      ...(path.length ? { parentOptionIds: [...path] } : {}),
      ...(pick.qty > 1 ? { quantity: pick.qty } : {}),
    });
    if (pick.options?.length) {
      const below = currentPicks(option.modifierGroups ?? [], pick.options, [...path, option.id]);
      if (!below) return null;
      picked.push(...below);
    }
  }
  return picked;
}

/**
 * The old order's dishes as cart lines priced from `menu`. A dish that is off the menu, sold out, or whose choices no
 * longer fit comes back in `skipped` by name, never dropped silently. The note is kept only where the store takes notes.
 */
export function rebuildReorder(menu: MenuSnapshot, tenantId: string, lines: readonly ReorderLine[], itemNotes: boolean): Rebuilt {
  const items = new Map<string, MenuItem>(menu.menuItems.map((item) => [item.id, item]));
  const rebuilt: Rebuilt = { lines: [], skipped: [] };
  for (const line of lines) {
    const item = items.get(line.dishId);
    const skip = (why: ReorderSkip) => rebuilt.skipped.push({ name: item?.name ?? line.name, why });
    if (!item) {
      skip("gone");
      continue;
    }
    if (!item.available) {
      skip("soldout");
      continue;
    }
    const selected = currentPicks(item.modifierGroups, line.options, []);
    if (!selected || !lineMeetsGroupRules(item, selected)) {
      skip("changed");
      continue;
    }
    rebuilt.lines.push({
      tenantId,
      menuSnapshotId: menu.id,
      menuItemId: item.id,
      menuItemName: item.name,
      basePriceRupiah: item.priceRupiah,
      quantity: line.qty,
      selectedModifierOptions: selected,
      note: itemNotes ? (line.note ?? "").slice(0, GUEST_ITEM_NOTE_MAX) : "",
    });
  }
  return rebuilt;
}
