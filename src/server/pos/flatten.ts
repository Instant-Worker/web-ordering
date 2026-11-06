// ESB: dihapus permanen nanti
import {
  PosMappingError,
  type PosMappings,
  type PosMenuGroup,
  type PosMenuItem,
  type PosOrderLine,
  type PosOrderModifier,
  type SendAs,
} from "./types";

/**
 * Flattens our multi-level customizations for a POS that holds one level (ESB). ADR-007.
 *
 * - Level 1 (a choice directly on the dish) is always sent, as a modifier with its own code.
 * - Deeper choices follow `external_mappings.send_as`:
 *   `extra` becomes another modifier on the same line, with its own code and price;
 *   `note` is written into the line note and its price is added to the nearest level-1 modifier.
 *   Without a mapping, a choice that costs money is sent as `extra` and a free one as `note`.
 * Totals never change: the sum of what is sent equals the sum of our line totals.
 */

// ---------------------------------------------------------------- Menu

export interface MenuDishNode {
  id: string;
  name: string;
  basePrice: number;
  groups: MenuGroupNode[];
}

export interface MenuGroupNode {
  id: string;
  name: string;
  minSelect: number;
  maxSelect: number;
  options: MenuOptionNode[];
}

export interface MenuOptionNode {
  id: string;
  priceDelta: number;
  dish: MenuDishNode;
}

export interface FlatMenu {
  items: PosMenuItem[];
  /** Rules the POS cannot hold, for staff to see (a required choice deeper than level 1). */
  warnings: string[];
}

/**
 * The most options one dish may carry in the POS menu after flattening. Priced choices below level 1 become
 * extra options, so a few levels can grow into thousands (3 levels of price = 3,615; ORD-13). Over it the menu is
 * still sent and staff are warned, so a merchant can raise its levels without the push failing.
 */
export const MAX_FLAT_OPTIONS_PER_DISH = 500;

/** Heading of the list of flatten warnings in Studio: some are rules the POS cannot hold, some only size, and the menu is sent either way. */
export const POS_MENU_NOTES_TITLE = "Catatan untuk menu di POS (menu tetap terkirim):";

const defaultSendAs = (price: number): SendAs => (price > 0 ? "extra" : "note");

export function flattenMenu(dishes: MenuDishNode[], mappings: PosMappings): FlatMenu {
  const missing = new Set<string>();
  const warnings: string[] = [];

  const codeOf = (kind: "dish" | "option", id: string, name: string): string => {
    const code = (kind === "dish" ? mappings.dishes : mappings.options).get(id)?.code;
    if (!code) {
      missing.add(`${kind} "${name}" (${id})`);
      return "";
    }
    return code;
  };

  const items = dishes.map((dish): PosMenuItem => {
    const groups: PosMenuGroup[] = [];

    // Deeper groups under a level-1 option become extra groups on the dish, named by their path.
    const addDeeperGroups = (parent: MenuDishNode, path: string) => {
      for (const group of parent.groups) {
        const options = group.options.filter(
          (option) => (mappings.options.get(option.id)?.sendAs ?? defaultSendAs(option.priceDelta)) === "extra",
        );
        if (group.minSelect > 0) {
          warnings.push(`"${path} > ${group.name}" is required, but ${dish.name} can only offer it as optional in the POS.`);
        }
        if (options.length > 0) {
          groups.push({
            ref: group.id,
            name: `${path} > ${group.name}`,
            minSelect: 0,
            maxSelect: Math.min(group.maxSelect, options.length),
            options: options.map((option) => ({
              ref: option.id,
              code: codeOf("option", option.id, option.dish.name),
              name: option.dish.name,
              price: option.priceDelta,
            })),
          });
        }
        for (const option of group.options) addDeeperGroups(option.dish, `${path} > ${option.dish.name}`);
      }
    };

    for (const group of dish.groups) {
      groups.push({
        ref: group.id,
        name: group.name,
        minSelect: group.minSelect,
        maxSelect: group.maxSelect,
        options: group.options.map((option) => ({
          ref: option.id,
          code: codeOf("option", option.id, option.dish.name),
          name: option.dish.name,
          price: option.priceDelta,
        })),
      });
    }
    for (const group of dish.groups) {
      for (const option of group.options) addDeeperGroups(option.dish, option.dish.name);
    }

    const optionCount = groups.reduce((sum, group) => sum + group.options.length, 0);
    if (optionCount > MAX_FLAT_OPTIONS_PER_DISH) {
      warnings.push(`${dish.name} has ${optionCount} options in the POS, over ${MAX_FLAT_OPTIONS_PER_DISH}. It is sent as is; the POS may be slow to load it. Send the deeper choices as notes or remove some.`);
    }

    return { ref: dish.id, code: codeOf("dish", dish.id, dish.name), name: dish.name, price: dish.basePrice, groups };
  });

  if (missing.size > 0) throw new PosMappingError([...missing]);
  return { items, warnings };
}

// ---------------------------------------------------------------- Orders

/** An order item with its customizations, as stored in `order_items`. */
export interface OrderItemNode {
  id: string;
  dishId: string;
  /** Null for a top-level item. */
  customizationOptionId: string | null;
  name: string;
  qty: number;
  unitPrice: number;
  lineTotal: number;
  note: string | null;
  children: OrderItemNode[];
}

/** Integer unit price when the total divides by qty; otherwise one unit named with the quantity. */
function modifier(ref: string, code: string, name: string, qty: number, lineTotal: number): PosOrderModifier {
  if (lineTotal % qty === 0) return { ref, code, name, qty, unitPrice: lineTotal / qty, lineTotal };
  return { ref, code, name: `${qty}x ${name}`, qty: 1, unitPrice: lineTotal, lineTotal };
}

export function flattenOrderItems(items: OrderItemNode[], mappings: PosMappings): PosOrderLine[] {
  const missing = new Set<string>();
  const codeFor = (item: OrderItemNode): string => {
    const code = item.customizationOptionId
      ? mappings.options.get(item.customizationOptionId)?.code
      : mappings.dishes.get(item.dishId)?.code;
    if (!code) {
      missing.add(`${item.customizationOptionId ? "option" : "dish"} "${item.name}" (${item.customizationOptionId ?? item.dishId})`);
      return "";
    }
    return code;
  };

  const lines = items.map((item): PosOrderLine => {
    const modifiers: PosOrderModifier[] = [];
    const notes: string[] = item.note ? [item.note] : [];

    for (const level1 of item.children) {
      let rolledUp = 0;
      const extras: PosOrderModifier[] = [];

      const walk = (node: OrderItemNode, path: string) => {
        for (const child of node.children) {
          const childPath = `${path} > ${child.name}`;
          const sendAs = (child.customizationOptionId && mappings.options.get(child.customizationOptionId)?.sendAs) ||
            defaultSendAs(child.lineTotal);
          if (sendAs === "note") {
            rolledUp += child.lineTotal;
            notes.push(childPath);
          } else {
            extras.push(modifier(child.id, codeFor(child), childPath, child.qty, child.lineTotal));
          }
          if (child.note) notes.push(`${childPath}: ${child.note}`);
          walk(child, childPath);
        }
      };
      walk(level1, level1.name);

      modifiers.push(modifier(level1.id, codeFor(level1), level1.name, level1.qty, level1.lineTotal + rolledUp), ...extras);
      if (level1.note) notes.push(`${level1.name}: ${level1.note}`);
    }

    return {
      ref: item.id,
      code: codeFor(item),
      name: item.name,
      qty: item.qty,
      unitPrice: item.unitPrice,
      lineTotal: item.lineTotal,
      note: notes.length > 0 ? notes.join("; ") : null,
      modifiers,
    };
  });

  if (missing.size > 0) throw new PosMappingError([...missing]);
  return lines;
}

/** Sum of everything a set of flattened lines charges. */
export const flatTotal = (lines: PosOrderLine[]): number =>
  lines.reduce((sum, line) => sum + line.lineTotal + line.modifiers.reduce((s, m) => s + m.lineTotal, 0), 0);

/** Sum of our order item tree, for comparison with `flatTotal`. */
export const treeTotal = (items: OrderItemNode[]): number =>
  items.reduce((sum, item) => sum + item.lineTotal + treeTotal(item.children), 0);
