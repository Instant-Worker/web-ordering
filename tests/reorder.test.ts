import { describe, expect, it } from "vitest";
import { rebuildReorder, reorderLines, type ReorderRow } from "@/lib/ordering/reorder";
import type { MenuItem, MenuSnapshot, ModifierGroup } from "@/types/ordering";

const row = (over: Partial<ReorderRow> & Pick<ReorderRow, "id">): ReorderRow => ({
  parent_order_item_id: null,
  dish_id: "d1",
  customization_option_id: null,
  qty: 1,
  note: null,
  name_snapshot: "Kopi Susu",
  ...over,
});

const sugar: ModifierGroup = {
  id: "g-sugar",
  name: "Gula",
  helperText: "",
  minSelections: 1,
  maxSelections: 1,
  modifierOptions: [
    { id: "o-less", name: "Sedikit", priceDeltaRupiah: 0 },
    { id: "o-more", name: "Banyak", priceDeltaRupiah: 2000 },
  ],
};
const boba: ModifierGroup = { id: "g-top", name: "Topping", helperText: "", minSelections: 0, maxSelections: 2, modifierOptions: [{ id: "o-boba", name: "Boba", priceDeltaRupiah: 3000, maxQty: 2 }] };

const dish = (over: Partial<MenuItem> & Pick<MenuItem, "id">): MenuItem =>
  ({ tenantId: "t1", name: over.id, priceRupiah: 25000, available: true, modifierGroups: [], ...over }) as MenuItem;
const menuOf = (...items: MenuItem[]) => ({ id: "m1", tenantId: "t1", menuItems: items }) as unknown as MenuSnapshot;

describe("reorderLines", () => {
  it("turns saved rows into dishes with their picks, per unit of the parent", () => {
    const rows = [
      row({ id: "a", qty: 2, note: "tanpa es" }),
      row({ id: "b", parent_order_item_id: "a", customization_option_id: "o-more", qty: 2 }),
      row({ id: "c", parent_order_item_id: "a", customization_option_id: "o-boba", qty: 4 }),
      row({ id: "e", dish_id: "d2", name_snapshot: "Roti" }),
    ];
    expect(reorderLines(rows)).toEqual([
      { dishId: "d1", name: "Kopi Susu", qty: 2, note: "tanpa es", options: [{ optionId: "o-more", qty: 1 }, { optionId: "o-boba", qty: 2 }] },
      { dishId: "d2", name: "Roti", qty: 1, note: null, options: [] },
    ]);
  });

  it("keeps picks made under a pick", () => {
    const rows = [
      row({ id: "a" }),
      row({ id: "b", parent_order_item_id: "a", customization_option_id: "o-more" }),
      row({ id: "c", parent_order_item_id: "b", customization_option_id: "o-less", qty: 3 }),
    ];
    expect(reorderLines(rows)[0].options).toEqual([{ optionId: "o-more", qty: 1, options: [{ optionId: "o-less", qty: 3 }] }]);
  });
});

describe("rebuildReorder", () => {
  const old = [{ dishId: "d1", name: "Kopi Susu lama", qty: 2, note: "tanpa es", options: [{ optionId: "o-more", qty: 1 }] }];

  it("prices from today's menu, not from the old order", () => {
    const menu = menuOf(dish({ id: "d1", name: "Kopi Susu", priceRupiah: 28000, modifierGroups: [sugar] }));
    const { lines, skipped } = rebuildReorder(menu, "t1", old, true);
    expect(skipped).toEqual([]);
    expect(lines).toEqual([
      {
        tenantId: "t1",
        menuSnapshotId: "m1",
        menuItemId: "d1",
        menuItemName: "Kopi Susu",
        basePriceRupiah: 28000,
        quantity: 2,
        selectedModifierOptions: [{ modifierGroupId: "g-sugar", modifierGroupName: "Gula", modifierOptionId: "o-more", modifierOptionName: "Banyak", priceDeltaRupiah: 2000 }],
        note: "tanpa es",
      },
    ]);
  });

  it("names a dish that is off the menu or sold out, and keeps the rest", () => {
    const menu = menuOf(dish({ id: "d2", name: "Roti", available: false }));
    const lines = [...old, { dishId: "d2", name: "Roti", qty: 1, note: null, options: [] }];
    const out = rebuildReorder(menu, "t1", lines, true);
    expect(out.lines).toEqual([]);
    expect(out.skipped).toEqual([
      { name: "Kopi Susu lama", why: "gone" },
      { name: "Roti", why: "soldout" },
    ]);
  });

  it("skips a dish whose option is gone, taken more often than now, or whose group now asks for more", () => {
    const gone = menuOf(dish({ id: "d1", modifierGroups: [{ ...sugar, modifierOptions: [sugar.modifierOptions[0]] }] }));
    expect(rebuildReorder(gone, "t1", old, true).skipped).toEqual([{ name: "d1", why: "changed" }]);

    const tooMany = menuOf(dish({ id: "d1", modifierGroups: [sugar, boba] }));
    const thrice = [{ dishId: "d1", name: "x", qty: 1, note: null, options: [{ optionId: "o-more", qty: 1 }, { optionId: "o-boba", qty: 3 }] }];
    expect(rebuildReorder(tooMany, "t1", thrice, true).skipped).toEqual([{ name: "d1", why: "changed" }]);

    const needsPick = menuOf(dish({ id: "d1", modifierGroups: [sugar] }));
    const bare = [{ dishId: "d1", name: "x", qty: 1, note: null, options: [] }];
    expect(rebuildReorder(needsPick, "t1", bare, true).skipped).toEqual([{ name: "d1", why: "changed" }]);
  });

  it("drops the note where the store takes none, and caps it where it does", () => {
    const menu = menuOf(dish({ id: "d1", modifierGroups: [sugar] }));
    expect(rebuildReorder(menu, "t1", old, false).lines[0].note).toBe("");
    const long = [{ ...old[0], note: "a".repeat(300) }];
    expect(rebuildReorder(menu, "t1", long, true).lines[0].note).toHaveLength(140);
  });

  it("restores an option taken twice with its quantity", () => {
    const menu = menuOf(dish({ id: "d1", modifierGroups: [sugar, boba] }));
    const twice = [{ dishId: "d1", name: "x", qty: 1, note: null, options: [{ optionId: "o-less", qty: 1 }, { optionId: "o-boba", qty: 2 }] }];
    const { lines, skipped } = rebuildReorder(menu, "t1", twice, true);
    expect(skipped).toEqual([]);
    expect(lines[0].selectedModifierOptions.at(-1)).toMatchObject({ modifierOptionId: "o-boba", quantity: 2 });
  });
});
