import { describe, expect, it } from "vitest";
import {
  flatTotal,
  flattenMenu,
  flattenOrderItems,
  treeTotal,
  type MenuDishNode,
  type OrderItemNode,
} from "@/server/pos/flatten";
import { PosMappingError, emptyMappings, type PosMappings, type SendAs } from "@/server/pos/types";

function mappings(dishes: Record<string, string>, options: Record<string, [string | null, SendAs | null]>): PosMappings {
  const m = emptyMappings();
  for (const [id, code] of Object.entries(dishes)) m.dishes.set(id, { code, sendAs: "item" });
  for (const [id, [code, sendAs]] of Object.entries(options)) m.options.set(id, { code, sendAs });
  return m;
}

const item = (id: string, name: string, lineTotal: number, children: OrderItemNode[] = [], extra: Partial<OrderItemNode> = {}): OrderItemNode => ({
  id,
  dishId: `dish-${id}`,
  customizationOptionId: extra.customizationOptionId ?? null,
  name,
  qty: 1,
  unitPrice: lineTotal,
  lineTotal,
  note: null,
  children,
  ...extra,
});
const option = (id: string, name: string, lineTotal: number, children: OrderItemNode[] = [], extra: Partial<OrderItemNode> = {}) =>
  item(id, name, lineTotal, children, { customizationOptionId: `opt-${id}`, ...extra });

// Pizza Bundle > Coca Cola > Big > Less ice
const pizzaOrder = () => [
  item("pizza", "Pizza Bundle", 120000, [
    option("cola", "Coca Cola", 0, [option("big", "Big", 5000, [option("ice", "Less ice", 0)])]),
  ]),
];

describe("flattenOrderItems", () => {
  it("sends level 1 as a modifier, a priced deeper choice as an extra and a free one as a note", () => {
    const lines = flattenOrderItems(
      pizzaOrder(),
      mappings({ "dish-pizza": "P01" }, { "opt-cola": ["C01", null], "opt-big": ["B01", null], "opt-ice": [null, null] }),
    );

    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatchObject({ code: "P01", lineTotal: 120000, note: "Coca Cola > Big > Less ice" });
    expect(lines[0].modifiers).toEqual([
      { ref: "cola", code: "C01", name: "Coca Cola", qty: 1, unitPrice: 0, lineTotal: 0 },
      { ref: "big", code: "B01", name: "Coca Cola > Big", qty: 1, unitPrice: 5000, lineTotal: 5000 },
    ]);
  });

  it("rolls the price of a choice sent as a note into its level-1 modifier, so totals match", () => {
    const tree = pizzaOrder();
    const lines = flattenOrderItems(
      tree,
      mappings({ "dish-pizza": "P01" }, { "opt-cola": ["C01", null], "opt-big": [null, "note"], "opt-ice": [null, "note"] }),
    );

    expect(lines[0].modifiers).toEqual([{ ref: "cola", code: "C01", name: "Coca Cola", qty: 1, unitPrice: 5000, lineTotal: 5000 }]);
    expect(lines[0].note).toBe("Coca Cola > Big; Coca Cola > Big > Less ice");
    expect(flatTotal(lines)).toBe(treeTotal(tree));
  });

  it("keeps integer rupiah when a rolled-up total does not divide by the quantity", () => {
    const tree = [item("tea", "Teh", 16000, [option("sugar", "Gula", 3000, [option("extra", "Extra", 1000)], { qty: 3, unitPrice: 1000 })])];
    const lines = flattenOrderItems(tree, mappings({ "dish-tea": "T01" }, { "opt-sugar": ["G01", null], "opt-extra": [null, "note"] }));

    expect(lines[0].modifiers[0]).toMatchObject({ name: "3x Gula", qty: 1, unitPrice: 4000, lineTotal: 4000 });
    expect(flatTotal(lines)).toBe(treeTotal(tree));
  });

  it("lists every missing POS code at once", () => {
    const run = () => flattenOrderItems(pizzaOrder(), mappings({}, { "opt-big": [null, "extra"] }));

    expect(run).toThrow(PosMappingError);
    try {
      run();
    } catch (error) {
      expect([...(error as PosMappingError).missing].sort()).toEqual([
        'dish "Pizza Bundle" (dish-pizza)',
        'option "Big" (opt-big)',
        'option "Coca Cola" (opt-cola)',
      ]);
      expect((error as PosMappingError).retryable).toBe(false);
    }
  });
});

describe("flattenMenu", () => {
  const dish = (id: string, name: string, basePrice: number, groups: MenuDishNode["groups"] = []): MenuDishNode => ({ id, name, basePrice, groups });
  const pizza = dish("pizza", "Pizza Bundle", 120000, [
    {
      id: "g-drink",
      name: "Minuman",
      minSelect: 1,
      maxSelect: 1,
      options: [
        {
          id: "o-cola",
          priceDelta: 0,
          dish: dish("cola", "Coca Cola", 15000, [
            {
              id: "g-size",
              name: "Ukuran",
              minSelect: 1,
              maxSelect: 1,
              options: [
                { id: "o-big", priceDelta: 5000, dish: dish("big", "Big", 0, [
                  { id: "g-ice", name: "Es", minSelect: 0, maxSelect: 1, options: [{ id: "o-less", priceDelta: 0, dish: dish("less", "Less ice", 0) }] },
                ]) },
                { id: "o-small", priceDelta: 0, dish: dish("small", "Small", 0) },
              ],
            },
          ]),
        },
      ],
    },
  ]);

  it("keeps level 1 as is and adds priced deeper choices as optional groups named by their path", () => {
    const menu = flattenMenu([pizza], mappings({ pizza: "P01" }, { "o-cola": ["C01", null], "o-big": ["B01", null] }));

    expect(menu.items[0].groups).toEqual([
      { ref: "g-drink", name: "Minuman", minSelect: 1, maxSelect: 1, options: [{ ref: "o-cola", code: "C01", name: "Coca Cola", price: 0 }] },
      { ref: "g-size", name: "Coca Cola > Ukuran", minSelect: 0, maxSelect: 1, options: [{ ref: "o-big", code: "B01", name: "Big", price: 5000 }] },
    ]);
    expect(menu.warnings).toEqual(['"Coca Cola > Ukuran" is required, but Pizza Bundle can only offer it as optional in the POS.']);
  });

  it("warns, and still sends the menu, when one dish flattens to more than 500 options", () => {
    // Level 1: 5 options, each with 10 priced sub-options that each carry 10 priced ones = 5 + 50 + 500 = 555.
    const leaves = (prefix: string) => Array.from({ length: 10 }, (_, i) => ({ id: `${prefix}-${i}`, priceDelta: 1000, dish: dish(`${prefix}-${i}`, `${prefix} ${i}`, 0) }));
    const mid = (prefix: string) =>
      Array.from({ length: 10 }, (_, i) => ({
        id: `${prefix}-${i}`,
        priceDelta: 1000,
        dish: dish(`${prefix}-${i}`, `${prefix} ${i}`, 0, [{ id: `g-${prefix}-${i}`, name: "Lagi", minSelect: 0, maxSelect: 10, options: leaves(`${prefix}-${i}`) }]),
      }));
    const top = Array.from({ length: 5 }, (_, i) => ({ id: `t-${i}`, priceDelta: 0, dish: dish(`t-${i}`, `T${i}`, 0, [{ id: `g-t-${i}`, name: "Ukuran", minSelect: 0, maxSelect: 10, options: mid(`t-${i}`) }]) }));
    const big = dish("big", "Paket Besar", 50000, [{ id: "g-top", name: "Pilih", minSelect: 1, maxSelect: 1, options: top }]);
    const all: Record<string, [string, SendAs | null]> = {};
    const walk = (d: MenuDishNode) => d.groups.forEach((g) => g.options.forEach((o) => { all[o.id] = [`C-${o.id}`, "extra"]; walk(o.dish); }));
    walk(big);

    const menu = flattenMenu([big], mappings({ big: "B01" }, all));
    expect(menu.items[0].groups.flatMap((g) => g.options)).toHaveLength(555);
    expect(menu.warnings).toEqual([expect.stringContaining("Paket Besar has 555 options in the POS, over 500")]);

    // Exactly at the limit is not a warning: 5 + 495 would be 500, so drop five leaves.
    const atLimit = dish("at", "Paket Pas", 50000, [{ id: "g-at", name: "Pilih", minSelect: 0, maxSelect: 1, options: Array.from({ length: 500 }, (_, i) => ({ id: `a-${i}`, priceDelta: 0, dish: dish(`a-${i}`, `A${i}`, 0) })) }]);
    const atMap: Record<string, [string, SendAs | null]> = Object.fromEntries(atLimit.groups[0].options.map((o) => [o.id, [`C-${o.id}`, null] as [string, SendAs | null]]));
    expect(flattenMenu([atLimit], mappings({ at: "A01" }, atMap)).warnings).toEqual([]);
    atLimit.groups[0].options.push({ id: "a-500", priceDelta: 0, dish: dish("a-500", "A500", 0) });
    atMap["a-500"] = ["C-a-500", null];
    expect(flattenMenu([atLimit], mappings({ at: "A01" }, atMap)).warnings).toHaveLength(1);
  });
});
