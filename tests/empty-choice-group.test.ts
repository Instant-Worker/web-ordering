import { describe, expect, it } from "vitest";
import { guestItem, type DishDraft } from "@/lib/menu/dish-preview";
import { shortRequiredGroups } from "@/server/menu/choice-availability";
import { buildModifierTree, type TreeOptionRow, type TreeRows } from "@/server/order/menu-tree";

/*
 * #543: a choice group that cannot be deleted (its options are in old orders) is switched off by
 * switching off its options, as Studio suggests. An optional group with nothing left is then not shown
 * to guests, and when no group is left the menu card adds the item directly (it shows "Pilih" only
 * while `modifierGroups` is not empty, OrderControls.tsx). A required group with nothing left still
 * marks the item Habis and is named in Studio (#449).
 */

const option = (id: string, group: string, available: boolean | null): TreeOptionRow => ({
  id,
  group_id: group,
  child_dish_id: `dish-${id}`,
  name: id,
  name_en: null,
  is_available: available,
  priceDelta: 0,
});

const tehTarik = (size: boolean[], extra: boolean[], sizeMin = 0): TreeRows => ({
  groupsByDish: new Map([
    [
      "teh",
      [
        { id: "ukuran", parent_dish_id: "teh", name: "Ukuran QA525", name_en: null, min_select: sizeMin, max_select: 1 },
        { id: "batas", parent_dish_id: "teh", name: "Batas QA525", name_en: null, min_select: 0, max_select: 5 },
      ],
    ],
  ]),
  optionsByGroup: new Map([
    ["ukuran", size.map((on, i) => option(`u${i}`, "ukuran", on))],
    ["batas", extra.map((on, i) => option(`b${i}`, "batas", on))],
  ]),
});

describe("the guest menu's choice groups (#543)", () => {
  it("leaves out an optional group whose options are all switched off, and keeps one with an option left", () => {
    const tree = buildModifierTree("teh", tehTarik([false, false], [true, false]), 5);
    expect(tree.complete).toBe(true);
    expect(tree.groups.map((g) => [g.name, g.modifierOptions.map((o) => o.id)])).toEqual([["Batas QA525", ["b0"]]]);
  });

  it("has no group left when every optional group is empty, so the card adds directly", () => {
    const tree = buildModifierTree("teh", tehTarik([false, false], [false, false]), 5);
    expect(tree).toEqual({ groups: [], complete: true });
  });

  it("keeps a required group with nothing left, so the item is Habis and Studio names the group (#449)", () => {
    const rows = tehTarik([false, false], [false, false], 1);
    const tree = buildModifierTree("teh", rows, 5);
    expect(tree.complete).toBe(false);
    expect(tree.groups.map((g) => g.name)).toEqual(["Ukuran QA525"]);
    expect(shortRequiredGroups("teh", rows, 5)).toEqual(["Ukuran QA525"]);
  });
});

describe("Studio's phone preview of the item (#543)", () => {
  const draft = (activeExtra: boolean, extraMin = 0): DishDraft => ({
    id: "teh",
    merchantId: "m1",
    name: "Teh Tarik QA",
    nameEn: null,
    description: null,
    descriptionEn: null,
    price: 12500,
    isActive: true,
    photoUrl: null,
    groups: [
      {
        id: "batas",
        name: "Batas QA525",
        nameEn: null,
        minSelect: extraMin,
        maxSelect: 5,
        options: [{ id: "a", name: "A", nameEn: null, priceDelta: 0, isActive: activeExtra }],
      },
    ],
  });

  it("shows what guests see: no empty optional group, and a required empty one makes it Habis", () => {
    expect(guestItem(draft(false)).modifierGroups).toEqual([]);
    expect(guestItem(draft(false)).available).toBe(true);
    expect(guestItem(draft(true)).modifierGroups.map((g) => g.name)).toEqual(["Batas QA525"]);
    const required = guestItem(draft(false, 1));
    expect([required.available, required.modifierGroups.map((g) => g.name)]).toEqual([false, ["Batas QA525"]]);
  });
});
