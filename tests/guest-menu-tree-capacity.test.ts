import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
import { buildModifierTree, type TreeGroupRow, type TreeOptionRow } from "@/server/order/menu-tree";
import { isSoldOut, stockSoldOut, type CatalogDish } from "@/server/counter/catalog";
import { GUEST_OPTION_QTY_MAX } from "@/lib/ordering/guest-order";

/*
 * ORD-13: what the guest menu offers must be what the server accepts. A group's "complete" counts the
 * units the options can give (their max_qty), as buildOrderLines counts them; an option the server would
 * refuse as out of stock is not offered.
 */

const group = (id: string, min: number, max: number): TreeGroupRow => ({ id, parent_dish_id: "dish", name: id, name_en: null, min_select: min, max_select: max });
const option = (id: string, groupId: string, extra: Partial<TreeOptionRow> = {}): TreeOptionRow => ({
  id, group_id: groupId, child_dish_id: `d-${id}`, name: id, name_en: null, is_available: null, priceDelta: 0, max_qty: 1, ...extra,
});
const tree = (groups: TreeGroupRow[], options: TreeOptionRow[]) => {
  const optionsByGroup = new Map<string, TreeOptionRow[]>();
  for (const o of options) optionsByGroup.set(o.group_id, [...(optionsByGroup.get(o.group_id) ?? []), o]);
  return buildModifierTree("dish", { groupsByDish: new Map([["dish", groups]]), optionsByGroup }, 3);
};

describe("a group's completeness counts units, not options", () => {
  it("keeps a group of min 3 with one option that may be taken 3 times", () => {
    const result = tree([group("g", 3, 3)], [option("keju", "g", { max_qty: 3 })]);
    expect(result.complete).toBe(true);
    expect(result.groups[0].modifierOptions.map((o) => [o.id, o.maxQty])).toEqual([["keju", 3]]);
  });

  it("is incomplete when the options cannot reach the min, however many there are", () => {
    expect(tree([group("g", 3, 3)], [option("a", "g", { max_qty: 1 }), option("b", "g", { max_qty: 1 })]).complete).toBe(false);
    expect(tree([group("g", 3, 3)], [option("a", "g", { max_qty: 2 }), option("b", "g", { max_qty: 1 })]).complete).toBe(true);
  });

  it("caps an option's capacity at what a guest may take, so a Studio max_qty of 99 does not pad it", () => {
    const over = GUEST_OPTION_QTY_MAX + 1;
    expect(tree([group("g", over, over)], [option("a", "g", { max_qty: 99 })]).complete).toBe(false);
    expect(tree([group("g", GUEST_OPTION_QTY_MAX, GUEST_OPTION_QTY_MAX)], [option("a", "g", { max_qty: 99 })]).complete).toBe(true);
  });

  it("hides a parent option whose required group below cannot be filled by capacity", () => {
    const rows = {
      groupsByDish: new Map([["dish", [group("top", 1, 1)]], ["d-kecap", [group("level", 2, 2)]]]),
      optionsByGroup: new Map([
        ["top", [option("kecap", "top"), option("polos", "top")]],
        ["level", [option("pedas", "level", { max_qty: 1 })]],
      ]),
    };
    const result = buildModifierTree("dish", rows, 3);
    expect(result.groups[0].modifierOptions.map((o) => o.id)).toEqual(["polos"]);
    expect(result.complete).toBe(true);
  });
});

describe("a sold-out option", () => {
  it("is left out, and does not count toward the group's capacity", () => {
    const result = tree([group("g", 2, 2)], [option("a", "g", { max_qty: 2, sold_out: true }), option("b", "g", { max_qty: 1 })]);
    expect(result.groups[0].modifierOptions.map((o) => o.id)).toEqual(["b"]);
    expect(result.complete).toBe(false);
  });

  it("makes an optional group disappear when every option is out", () => {
    const result = tree([group("g", 0, 2)], [option("a", "g", { sold_out: true })]);
    expect(result.groups).toEqual([]);
    expect(result.complete).toBe(true);
  });

  it("is judged by the same rule as the server's isDishAvailable", () => {
    const dish = (trackStock: boolean, qtyOnHand: number | null, autoSoldOut: boolean) => ({ trackStock, qtyOnHand, autoSoldOut }) as CatalogDish;
    for (const [track, qty, auto] of [[true, 0, true], [true, -1, true], [true, null, true], [true, 0, false], [true, 4, true], [false, 0, true]] as const) {
      expect(stockSoldOut({ trackStock: track, qtyOnHand: qty, autoSoldOut: auto })).toBe(isSoldOut(dish(track, qty, auto)));
    }
    expect(stockSoldOut({ trackStock: true, qtyOnHand: null, autoSoldOut: true })).toBe(true);
    expect(stockSoldOut({ trackStock: true, qtyOnHand: 0, autoSoldOut: false })).toBe(false);
  });
});

describe("an option's photo", () => {
  it("is sent as images, and left out when the dish has none", () => {
    const result = tree([group("g", 0, 2)], [option("a", "g", { image: "/media/a.webp" }), option("b", "g", { image: null })]);
    expect(result.groups[0].modifierOptions.map((o) => o.images)).toEqual([["/media/a.webp"], undefined]);
    expect(Object.keys(result.groups[0].modifierOptions[1])).not.toContain("images");
  });
});
