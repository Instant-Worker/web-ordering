import { describe, expect, it } from "vitest";
import { nostroFixtureMenu } from "@/lib/catalog/fixture";
import { dishesOverLimit, dishQuantity, dishRoom, exceedsMaxQty, findPlainLine, getMenuItemQuantity, mergeCartLine, refusedAddNotice, setLineQuantity } from "@/lib/ordering/cart";
import { getOrderingCopy } from "@/lib/ordering/copy";
import { getPairingSuggestions } from "@/lib/ordering/pairing";
import type { CartLine, MenuSnapshot } from "@/types/ordering";

function line(overrides: Partial<CartLine> = {}): Omit<CartLine, "id"> {
  return {
    tenantId: "tenant_nostro_cafe",
    menuSnapshotId: "menu",
    menuItemId: "dish-a",
    menuItemName: "Dish A",
    basePriceRupiah: 30000,
    quantity: 1,
    selectedModifierOptions: [],
    note: "",
    ...overrides,
  };
}

const option = (id: string) => ({
  modifierGroupId: "group",
  modifierGroupName: "Group",
  modifierOptionId: id,
  modifierOptionName: id,
  priceDeltaRupiah: 0,
});

let nextId = 0;
const createId = () => `line-${++nextId}`;

describe("merging cart lines", () => {
  it("raises the quantity when the same dish is added again with the same choices and note", () => {
    const first = mergeCartLine([], line(), createId);
    const merged = mergeCartLine(first, line({ quantity: 2 }), createId);
    expect(merged).toHaveLength(1);
    expect(merged[0]).toMatchObject({ id: first[0].id, quantity: 3 });
  });

  it("counts the store's maximum per dish across lines and refuses an add past it whole (#216)", () => {
    const first = mergeCartLine([], line({ quantity: 19 }), createId, 20);
    expect(exceedsMaxQty(first, line(), 20)).toBe(false);
    expect(exceedsMaxQty(first, line({ quantity: 2 }), 20)).toBe(true);
    // Refused, never trimmed: the cart stays as it was.
    expect(mergeCartLine(first, line({ quantity: 5 }), createId, 20)).toBe(first);
    expect(mergeCartLine([], line({ quantity: 25 }), createId, 20)).toEqual([]);
    // Another line of the same dish with another note counts towards the same maximum.
    expect(exceedsMaxQty(first, line({ quantity: 2, note: "tanpa es" }), 20)).toBe(true);
    const two = mergeCartLine(first, line({ quantity: 1, note: "tanpa es" }), createId, 20);
    expect(two).toHaveLength(2);
    expect(dishQuantity(two, "dish-a")).toBe(20);
    expect(dishRoom(two, "dish-a", 20)).toBe(0);
    expect(dishRoom(two, "dish-a", 20, two[1].id)).toBe(1);
    // The demo menu has no maximum.
    expect(dishRoom(first, "dish-a", undefined)).toBe(Infinity);
    expect(exceedsMaxQty(first, line({ quantity: 50 }), undefined)).toBe(false);
  });

  it("tells the guest only about a refused add, naming the dish (#267)", () => {
    const copy = getOrderingCopy("id");
    const lines = mergeCartLine([], line({ quantity: 18 }), createId, 20);
    // Filling the room exactly is a success: no "Maksimal" toast.
    expect(refusedAddNotice(lines, line({ quantity: 2 }), 20, copy)).toBeNull();
    expect(refusedAddNotice(lines, line({ quantity: 3 }), 20, copy)).toBe(`Maksimal 20 ${line().menuItemName} per pesanan.`);
    expect(refusedAddNotice(lines, line({ quantity: 99 }), undefined, copy)).toBeNull();
    expect(getOrderingCopy("en").qtyLimit(20, "Ice Americano")).toBe("Up to 20 Ice Americano per order.");
  });

  it("names every dish a restored cart holds more of than the maximum, without trimming it (#267, #272)", () => {
    // Saved when the limit was 20; the store now allows 10.
    let lines = mergeCartLine([], line({ quantity: 8 }), createId);
    lines = mergeCartLine(lines, line({ quantity: 6, note: "tanpa es" }), createId);
    lines = mergeCartLine(lines, line({ menuItemId: "dish-b", menuItemName: "Kopi", quantity: 11 }), createId);
    lines = mergeCartLine(lines, line({ menuItemId: "dish-c", menuItemName: "Teh", quantity: 2 }), createId);
    expect(dishesOverLimit(lines, 10)).toEqual([
      { menuItemId: "dish-a", name: line().menuItemName, quantity: 14 },
      { menuItemId: "dish-b", name: "Kopi", quantity: 11 },
    ]);
    expect(dishesOverLimit(lines, 14)).toEqual([]);
    expect(dishesOverLimit(lines, undefined)).toEqual([]);
    expect(getOrderingCopy("id").qtyOver(10, ["Ice Americano", "Kopi"])).toBe("Maksimal 10 per pesanan untuk Ice Americano dan Kopi. Kurangi jumlahnya di keranjang.");
    expect(getOrderingCopy("en").qtyOver(10, ["Ice Americano", "Kopi", "Teh"])).toBe("Up to 10 per order for Ice Americano, Kopi, and Teh. Lower it in your cart.");
  });

  it("raises a line in the cart only while the dish is under the maximum (#216)", () => {
    let lines = mergeCartLine([], line({ quantity: 10 }), createId, 20);
    lines = mergeCartLine(lines, line({ quantity: 9, note: "tanpa es" }), createId, 20);
    const [plain, noted] = lines;
    const raised = setLineQuantity(lines, noted.id, 10, 20);
    expect(raised.find((l) => l.id === noted.id)?.quantity).toBe(10);
    expect(setLineQuantity(raised, plain.id, 11, 20)).toBe(raised);
    // Lowering always works, and below 1 removes the line.
    expect(setLineQuantity(raised, plain.id, 3, 20).find((l) => l.id === plain.id)?.quantity).toBe(3);
    expect(setLineQuantity(raised, plain.id, 0, 20)).toHaveLength(1);
  });

  it("treats choices in a different order as the same line", () => {
    const first = mergeCartLine([], line({ selectedModifierOptions: [option("x"), option("y")] }), createId);
    const merged = mergeCartLine(first, line({ selectedModifierOptions: [option("y"), option("x")] }), createId);
    expect(merged).toHaveLength(1);
    expect(merged[0].quantity).toBe(2);
  });

  it("keeps separate lines for different choices or notes", () => {
    let lines = mergeCartLine([], line(), createId);
    lines = mergeCartLine(lines, line({ selectedModifierOptions: [option("x")] }), createId);
    lines = mergeCartLine(lines, line({ note: "not spicy" }), createId);
    expect(lines).toHaveLength(3);
    expect(findPlainLine(lines, "dish-a")?.id).toBe(lines[0].id);
    expect(getMenuItemQuantity(lines, "dish-a")).toBe(3);
  });
});

describe("pairing suggestions", () => {
  const menu = nostroFixtureMenu;
  const byName = (name: string) => menu.menuItems.find((menuItem) => menuItem.name === name)!;

  it("suggests drinks for a food order, cold and hot interleaved", () => {
    const suggestions = getPairingSuggestions(menu, [{ menuItemId: byName("Chicken Sambal Matah").id }], { limit: 4, includeFeatured: false });
    expect(suggestions.map((menuItem) => menuItem.section)).toEqual(["Cold Drinks", "Hot Drinks", "Cold Drinks", "Hot Drinks"]);
    // Featured and photographed dishes come first.
    expect(suggestions[0].name).toBe("Kopi Susu Gula Aren");
  });

  it("stops suggesting a section once the cart already has it", () => {
    const suggestions = getPairingSuggestions(
      menu,
      [{ menuItemId: byName("Chicken Sambal Matah").id }, { menuItemId: byName("Kopi Susu Gula Aren").id }],
      { includeFeatured: false },
    );
    expect(suggestions.length).toBeGreaterThan(0);
    expect(suggestions.every((menuItem) => menuItem.section === "Pastries & Cakes")).toBe(true);
  });

  it("never suggests sold-out dishes or dishes already in the cart", () => {
    const inCart = byName("Almond Chocolate Croissant").id;
    const suggestions = getPairingSuggestions(menu, [{ menuItemId: inCart }], { limit: 50 });
    expect(suggestions.every((menuItem) => menuItem.available && menuItem.id !== inCart)).toBe(true);
  });

  it("falls back to featured dishes only when asked to", () => {
    const noRules: MenuSnapshot = { ...menu, pairingRules: [] };
    const cart = [{ menuItemId: byName("Rice").id }];
    expect(getPairingSuggestions(noRules, cart, { includeFeatured: false })).toEqual([]);
    expect(getPairingSuggestions(noRules, cart).map((menuItem) => menuItem.id)).toEqual(
      menu.featuredMenuItemIds.filter((id) => menu.menuItems.find((menuItem) => menuItem.id === id)?.available),
    );
  });

  it("matches Studio rules on the category, not its name, when two categories share a name", () => {
    const item = (id: string, categoryId: string) => ({ ...byName("Rice"), id, categoryId, section: "Minuman", available: true });
    const twins: MenuSnapshot = {
      ...menu,
      featuredMenuItemIds: [],
      menuItems: [item("food", "cat-food"), item("cold", "cat-cold"), item("hot", "cat-hot")],
      pairingRules: [{ whenSection: "Minuman", suggestSections: ["Minuman"], whenCategoryId: "cat-food", suggestCategoryIds: ["cat-cold"] }],
    };
    const food = { ...twins.menuItems[0], section: "Makanan" };
    twins.menuItems[0] = food;
    expect(getPairingSuggestions(twins, [{ menuItemId: "food" }]).map((m) => m.id)).toEqual(["cold"]);
  });
});
