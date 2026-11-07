import { describe, expect, it } from "vitest";
import { choicesKey, hasRequiredChoice, isTooDeepForChat, pickedNames, startingPrice } from "@/lib/ordering/kak-servi-dish";
import type { MenuItem, ModifierGroup, ModifierOption, SelectedModifierOption } from "@/types/ordering";

/* ROB-03b: what Kak Servi's dish card says about a dish with choices comes from the menu, never from the chat. */

const option = (id: string, delta: number, groups?: ModifierGroup[]): ModifierOption => ({ id, name: id, priceDeltaRupiah: delta, ...(groups ? { modifierGroups: groups } : {}) });
const group = (id: string, min: number, max: number, options: ModifierOption[]): ModifierGroup => ({ id, name: id, helperText: "", minSelections: min, maxSelections: max, modifierOptions: options });
const dish = (groups: ModifierGroup[], price = 20000): MenuItem => ({ id: "d", name: "Mie", priceRupiah: price, modifierGroups: groups }) as MenuItem;
const picked = (id: string, extra: Partial<SelectedModifierOption> = {}): SelectedModifierOption => ({ modifierGroupId: "g", modifierGroupName: "g", modifierOptionId: id, modifierOptionName: id, priceDeltaRupiah: 0, ...extra });

describe("hasRequiredChoice", () => {
  it("is true only when some group needs a pick", () => {
    expect(hasRequiredChoice(dish([group("a", 0, 2, [option("x", 0)])]))).toBe(false);
    expect(hasRequiredChoice(dish([group("a", 1, 1, [option("x", 0)])]))).toBe(true);
    expect(hasRequiredChoice(dish([]))).toBe(false);
  });
});

describe("startingPrice", () => {
  it("adds the cheapest way to fill each required group and says 'from' when options differ", () => {
    const size = group("size", 1, 1, [option("reg", 0), option("large", 5000)]);
    expect(startingPrice(dish([size]))).toEqual({ priceRupiah: 20000, from: true });
    const cheapest = group("size", 1, 1, [option("reg", 2000), option("large", 5000)]);
    expect(startingPrice(dish([cheapest]))).toEqual({ priceRupiah: 22000, from: true });
  });
  it("is exact when every option of a required group costs the same", () => {
    expect(startingPrice(dish([group("lvl", 1, 1, [option("1", 0), option("2", 0)])]))).toEqual({ priceRupiah: 20000, from: false });
  });
  it("counts min picks, ignores optional groups, and leaves a single-option group exact", () => {
    const two = group("topping", 2, 3, [option("a", 1000), option("b", 3000), option("c", 2000)]);
    const extra = group("extra", 0, 1, [option("e", 9000)]);
    expect(startingPrice(dish([two, extra]))).toEqual({ priceRupiah: 23000, from: true });
    expect(startingPrice(dish([group("one", 1, 1, [option("only", 4000)])]))).toEqual({ priceRupiah: 24000, from: false });
  });
  it("says 'from' when a required choice opens groups of its own, since their prices are not summed", () => {
    const nested = group("pack", 1, 1, [option("p", 0, [group("inner", 1, 1, [option("i", 1000)])])]);
    expect(startingPrice(dish([nested])).from).toBe(true);
  });
});

describe("isTooDeepForChat", () => {
  const chain = (levels: number): ModifierGroup[] => {
    let groups: ModifierGroup[] = [group("g1", 1, 1, [option("o1", 0)])];
    for (let level = 2; level <= levels; level += 1) groups = [group(`g${level}`, 1, 1, [option(`o${level}`, 0, groups)])];
    return groups;
  };
  it("allows three levels and sends four or five to the menu", () => {
    expect(isTooDeepForChat(dish(chain(3)))).toBe(false);
    expect(isTooDeepForChat(dish(chain(4)))).toBe(true);
    expect(isTooDeepForChat(dish(chain(5)))).toBe(true);
    expect(isTooDeepForChat(dish([]))).toBe(false);
  });
});

describe("pickedNames and choicesKey", () => {
  it("lists outer options first and shows a count only above one", () => {
    const names = pickedNames([picked("deep", { parentOptionIds: ["a", "b"] }), picked("top", { quantity: 2 }), picked("mid", { parentOptionIds: ["a"] })]);
    expect(names).toEqual(["top ×2", "mid", "deep"]);
  });
  it("gives the same key for the same picks in any order, and tells different picks apart", () => {
    expect(choicesKey([picked("a"), picked("b")])).toBe(choicesKey([picked("b"), picked("a")]));
    expect(choicesKey([picked("a")])).not.toBe(choicesKey([picked("a", { quantity: 2 })]));
    expect(choicesKey([picked("a")])).not.toBe(choicesKey([picked("a", { parentOptionIds: ["x"] })]));
  });
});
