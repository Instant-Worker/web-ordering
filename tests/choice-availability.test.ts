import { describe, expect, it } from "vitest";
import { shortRequiredGroups } from "@/server/menu/choice-availability";
import type { TreeOptionRow, TreeRows } from "@/server/order/menu-tree";

const option = (id: string, group: string, available: boolean | null = null): TreeOptionRow => ({
  id,
  group_id: group,
  child_dish_id: `dish-${id}`,
  name: id,
  name_en: null,
  is_available: available,
  priceDelta: 0,
});

// #449, R-STU-5-13: the editor warns when a required group has nothing left to pick at a branch.
describe("shortRequiredGroups", () => {
  const rows = (spicy: boolean[], topping: boolean[]): TreeRows => ({
    groupsByDish: new Map([
      [
        "nasi",
        [
          { id: "pedas", parent_dish_id: "nasi", name: "Level pedas", name_en: null, min_select: 1, max_select: 1 },
          { id: "topping", parent_dish_id: "nasi", name: "Topping", name_en: null, min_select: 0, max_select: 2 },
        ],
      ],
    ]),
    optionsByGroup: new Map([
      ["pedas", spicy.map((on, i) => option(`p${i}`, "pedas", on))],
      ["topping", topping.map((on, i) => option(`t${i}`, "topping", on))],
    ]),
  });

  it("names a required group whose options are all switched off, and not an optional one", () => {
    expect(shortRequiredGroups("nasi", rows([false, false, false], [false]), 1)).toEqual(["Level pedas"]);
  });

  it("says nothing while one option of each required group is left", () => {
    expect(shortRequiredGroups("nasi", rows([false, true, false], [false]), 1)).toEqual([]);
  });
});
