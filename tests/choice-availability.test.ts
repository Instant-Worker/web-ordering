import { describe, expect, it, vi } from "vitest";
import { choicesShortAt, shortRequiredGroups } from "@/server/menu/choice-availability";
import type { Kysely } from "kysely";
import type { DB } from "@/server/db/types";
import type { TreeOptionRow, TreeRows } from "@/server/order/menu-tree";

// Every branch's required group is empty, so the only thing left to decide is which branches are asked.
vi.mock("@/server/order/modifier-rows", () => ({
  loadModifierRows: async () => ({
    groupsByDish: new Map([["nasi", [{ id: "pedas", parent_dish_id: "nasi", name: "Level pedas", name_en: null, min_select: 1, max_select: 1 }]]]),
    optionsByGroup: new Map([["pedas", []]]),
    maxDepth: 1,
  }),
}));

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

  it("counts units: a group of 3 with one option taken up to 3 times is not short, with 2 times it is (ORD-13)", () => {
    const one = (maxQty: number): TreeRows => ({
      groupsByDish: new Map([["nasi", [{ id: "tp", parent_dish_id: "nasi", name: "Topping", name_en: null, min_select: 3, max_select: 3 }]]]),
      optionsByGroup: new Map([["tp", [{ ...option("t0", "tp", true), max_qty: maxQty }]]]),
    });
    expect(shortRequiredGroups("nasi", one(3), 1)).toEqual([]);
    expect(shortRequiredGroups("nasi", one(2), 1)).toEqual(["Topping"]);
  });
});

// #567: a branch that does not sell the item is not named in its "required group is empty" warning.
describe("choicesShortAt", () => {
  const db = {} as Kysely<DB>;
  const stores = [
    { storeId: "kemang", storeName: "Kemang", channel: "dine_in" },
    { storeId: "tebet", storeName: "Tebet", channel: "dine_in" },
  ];

  it("names every branch asked", async () => {
    expect((await choicesShortAt(db, "m", "nasi", stores)).map((s) => s.storeName)).toEqual(["Kemang", "Tebet"]);
  });

  it("leaves out a branch that does not sell the item", async () => {
    expect((await choicesShortAt(db, "m", "nasi", stores, new Set(["tebet"]))).map((s) => s.storeName)).toEqual(["Kemang"]);
  });
});
