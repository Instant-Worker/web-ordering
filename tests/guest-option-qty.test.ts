import { randomUUID } from "node:crypto";
import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
import { getCartLineUnitPrice, getCartTotal, mergeCartLine, resolveSelectedModifierOptions, validateModifierSelections } from "@/lib/ordering/cart";
import { restoreCart, serializeCart } from "@/lib/ordering/cart-storage";
import { getOrderingCopy } from "@/lib/ordering/copy";
import { defaultSelections, groupKey, optionTree, pickedTree, setOptionQty, toggleOption, type Selections } from "@/lib/ordering/customization";
import { cartItems, GUEST_OPTION_QTY_MAX } from "@/lib/ordering/guest-order";
import type { Catalog, CatalogDish, CatalogGroup, CatalogOption } from "@/server/counter/catalog";
import { buildOrderLines, type ItemInput, type OptionInput } from "@/server/counter/orders";
import { buildModifierTree, type TreeGroupRow, type TreeOptionRow } from "@/server/order/menu-tree";
import type { CartLine, MenuItem, MenuSnapshot, ModifierGroup } from "@/types/ordering";

/*
 * #447: Studio's "Boleh diambil berapa kali" (max_qty) and "Langsung terpilih" (is_default) reach the
 * guest page. One menu feeds both sides, as in nested-customizations.test.ts: the rows the guest menu is
 * built from and the Catalog `buildOrderLines` prices the order with, so the page and the server agree.
 */

const copy = getOrderingCopy("id");

// Es Teh: Topping (pick 0 to 5): Boba up to 3x, Jelly (once). Mie Goreng: Saus (pick 0 to 2): Kecap (default), Sambal;
// Kecap carries its own Level (pick 1): Pedas (default), Sedang (default too, a radio takes the first one).
const dishes: { id: string; name: string; price: number; kind: "item" | "modifier" }[] = [
  { id: "esteh", name: "Es Teh", price: 10000, kind: "item" },
  { id: "mie", name: "Mie Goreng", price: 20000, kind: "item" },
  { id: "boba", name: "Boba", price: 0, kind: "modifier" },
  { id: "jelly", name: "Jelly", price: 0, kind: "modifier" },
  { id: "kecap", name: "Kecap", price: 0, kind: "modifier" },
  { id: "sambal", name: "Sambal", price: 0, kind: "modifier" },
  { id: "pedas", name: "Pedas", price: 0, kind: "modifier" },
  { id: "sedang", name: "Sedang", price: 0, kind: "modifier" },
];
const groupRows: TreeGroupRow[] = [
  { id: "g-topping", parent_dish_id: "esteh", name: "Topping", name_en: null, min_select: 0, max_select: 5 },
  { id: "g-saus", parent_dish_id: "mie", name: "Saus", name_en: null, min_select: 0, max_select: 2 },
  { id: "g-level", parent_dish_id: "kecap", name: "Level", name_en: null, min_select: 1, max_select: 1 },
];
const optionRows: TreeOptionRow[] = [
  { id: "o-boba", group_id: "g-topping", child_dish_id: "boba", name: "Boba", name_en: null, is_available: null, priceDelta: 3000, max_qty: 3, is_default: false },
  { id: "o-jelly", group_id: "g-topping", child_dish_id: "jelly", name: "Jelly", name_en: null, is_available: null, priceDelta: 2000, max_qty: 1, is_default: false },
  { id: "o-kecap", group_id: "g-saus", child_dish_id: "kecap", name: "Kecap", name_en: null, is_available: null, priceDelta: 1500, max_qty: 2, is_default: true },
  { id: "o-sambal", group_id: "g-saus", child_dish_id: "sambal", name: "Sambal", name_en: null, is_available: null, priceDelta: 1000, max_qty: 1, is_default: false },
  { id: "o-pedas", group_id: "g-level", child_dish_id: "pedas", name: "Pedas", name_en: null, is_available: null, priceDelta: 500, max_qty: 1, is_default: true },
  { id: "o-sedang", group_id: "g-level", child_dish_id: "sedang", name: "Sedang", name_en: null, is_available: null, priceDelta: 0, max_qty: 1, is_default: true },
];

function rows(options = optionRows) {
  const groupsByDish = new Map<string, TreeGroupRow[]>();
  for (const g of groupRows) groupsByDish.set(g.parent_dish_id, [...(groupsByDish.get(g.parent_dish_id) ?? []), g]);
  const optionsByGroup = new Map<string, TreeOptionRow[]>();
  for (const o of options) optionsByGroup.set(o.group_id, [...(optionsByGroup.get(o.group_id) ?? []), o]);
  return { groupsByDish, optionsByGroup };
}

function catalog(): Catalog {
  const dishMap = new Map<string, CatalogDish>(
    dishes.map((d) => [
      d.id,
      {
        id: d.id, name: d.name, kind: d.kind, sku: null, plu: null, basePrice: d.price, taxCategoryId: null, isActive: true, trackStock: false,
        qtyOnHand: null, autoSoldOut: true, lowStockAt: null, channelPrices: new Map(), categoryIds: [], imageUrl: null, openPrice: null, buttonColor: null, notSoldHere: false,
      },
    ]),
  );
  const groups = new Map<string, CatalogGroup>();
  const groupsByDish = new Map<string, CatalogGroup[]>();
  for (const [index, g] of groupRows.entries()) {
    const group: CatalogGroup = {
      id: g.id, parentDishId: g.parent_dish_id, name: g.name, minSelect: g.min_select, maxSelect: g.max_select, sortOrder: index,
      optionIds: optionRows.filter((o) => o.group_id === g.id).map((o) => o.id),
    };
    groups.set(g.id, group);
    groupsByDish.set(g.parent_dish_id, [...(groupsByDish.get(g.parent_dish_id) ?? []), group]);
  }
  const options = new Map<string, CatalogOption>(
    optionRows.map((o, index) => [
      o.id,
      { id: o.id, groupId: o.group_id, childDishId: o.child_dish_id, priceDelta: o.priceDelta, isDefault: Boolean(o.is_default), maxQty: o.max_qty ?? 1, sortOrder: index, overrides: [] },
    ]),
  );
  return { merchantId: "m", storeId: "s", categories: [], dishes: dishMap, groups, groupsByDish, options };
}

function item(id: "esteh" | "mie"): MenuItem {
  const dish = dishes.find((d) => d.id === id)!;
  const tree = buildModifierTree(id, rows(), 5);
  return {
    id, tenantId: "m", categoryId: "c", section: "Minuman", name: dish.name, priceRupiah: dish.price, artworkTone: "sage", imageSrc: "",
    imageAlt: dish.name, imageSource: "MERCHANT", hasDishPhoto: false, animationVariant: "drift", available: tree.complete, modifierGroups: tree.groups,
  };
}

const lineFor = (menuItem: MenuItem, selections: Selections, quantity = 1): CartLine => ({
  id: "line-1", tenantId: "m", menuSnapshotId: "db:s:dine_in", menuItemId: menuItem.id, menuItemName: menuItem.name, basePriceRupiah: menuItem.priceRupiah,
  quantity, note: "", selectedModifierOptions: resolveSelectedModifierOptions(menuItem, selections),
});

function serverTotal(lines: CartLine[]): number {
  type Sent = { optionId: string; qty: number; options?: Sent[] };
  const withIds = (list: Sent[] | undefined): OptionInput[] | undefined =>
    list?.map((option) => ({ id: randomUUID(), optionId: option.optionId, qty: option.qty, options: withIds(option.options) }));
  const items: ItemInput[] = cartItems(lines).map((i) => ({ id: randomUUID(), dishId: i.dishId, qty: i.qty, options: withIds(i.options as Sent[]) }));
  const built = buildOrderLines(catalog(), "dine_in", items, { offline: false, maxDepth: 5, allowNotes: true, allowOpenPrice: false });
  return built.reduce((sum, line) => sum + line.lineTotal, 0);
}

const topping = (menuItem: MenuItem): ModifierGroup => menuItem.modifierGroups[0];

describe("the guest menu carries Studio's per-option settings (#447)", () => {
  it("sends maxQty above 1 and isDefault when set", () => {
    const [boba, jelly] = topping(item("esteh")).modifierOptions;
    expect(boba).toMatchObject({ id: "o-boba", maxQty: 3 });
    const [kecap, sambal] = item("mie").modifierGroups[0].modifierOptions;
    expect(kecap).toMatchObject({ id: "o-kecap", isDefault: true, maxQty: 2 });
    // Reverse: an option taken once and not preselected carries neither key, so the menu JSON is as before.
    expect(Object.keys(jelly)).not.toContain("maxQty");
    expect(Object.keys(jelly)).not.toContain("isDefault");
    expect(Object.keys(sambal)).not.toContain("isDefault");
  });

  it("caps maxQty at what a guest order may carry", () => {
    const many = optionRows.map((o) => (o.id === "o-boba" ? { ...o, max_qty: 99 } : o));
    const boba = buildModifierTree("esteh", rows(many), 5).groups[0].modifierOptions[0];
    expect(boba.maxQty).toBe(GUEST_OPTION_QTY_MAX);
  });
});

describe("an option taken more than once (#447)", () => {
  it("goes up to its maximum and no further", () => {
    const menuItem = item("esteh");
    let selections = toggleOption({}, [], topping(menuItem), "o-boba");
    selections = setOptionQty(selections, [], topping(menuItem), "o-boba", 3);
    expect(selections[groupKey([], "g-topping")]).toEqual(["o-boba", "o-boba", "o-boba"]);
    // A fourth is refused, as Studio's "3" says.
    expect(setOptionQty(selections, [], topping(menuItem), "o-boba", 4)).toBe(selections);
  });

  it("is refused above 1 for an option Studio lets be taken once", () => {
    const menuItem = item("esteh");
    const selections = toggleOption({}, [], topping(menuItem), "o-jelly");
    expect(setOptionQty(selections, [], topping(menuItem), "o-jelly", 2)).toBe(selections);
  });

  it("counts toward the group's maximum, as the server counts it", () => {
    const menuItem = item("mie");
    const saus = menuItem.modifierGroups[0];
    let selections = setOptionQty(toggleOption({}, [], saus, "o-kecap"), [], saus, "o-kecap", 2);
    // Kecap 2x fills "pick up to 2", so Sambal cannot join it.
    expect(toggleOption(selections, [], saus, "o-sambal")).toBe(selections);
    selections = setOptionQty(selections, [], saus, "o-kecap", 1);
    expect(toggleOption(selections, [], saus, "o-sambal")[groupKey([], "g-saus")]).toEqual(["o-kecap", "o-sambal"]);
  });

  it("is unpicked whole by its checkbox, with what was picked below it", () => {
    const menuItem = item("mie");
    const saus = menuItem.modifierGroups[0];
    let selections = defaultSelections(menuItem.modifierGroups);
    selections = setOptionQty(selections, [], saus, "o-kecap", 2);
    selections = toggleOption(selections, [], saus, "o-kecap");
    expect(selections[groupKey([], "g-saus")]).toEqual([]);
    expect(selections[groupKey(["o-kecap"], "g-level")]).toBeUndefined();
  });

  it("prices each one, and the options below it once per unit of it, the way the server does", () => {
    const menuItem = item("mie");
    const saus = menuItem.modifierGroups[0];
    const selections = setOptionQty(defaultSelections(menuItem.modifierGroups), [], saus, "o-kecap", 2);
    const line = lineFor(menuItem, selections, 2);
    // (20.000 + Kecap 1.500 x 2 + Pedas 500 x 2) x 2
    expect(getCartLineUnitPrice(line)).toBe(24000);
    expect(getCartTotal([line])).toBe(48000);
    expect(serverTotal([line])).toBe(getCartTotal([line]));
  });

  it("sends its quantity, and 1 for an option picked once", () => {
    const menuItem = item("esteh");
    let selections = toggleOption({}, [], topping(menuItem), "o-boba");
    selections = setOptionQty(selections, [], topping(menuItem), "o-boba", 3);
    selections = toggleOption(selections, [], topping(menuItem), "o-jelly");
    const selected = resolveSelectedModifierOptions(menuItem, selections);
    expect(optionTree(selected)).toEqual([{ optionId: "o-boba", qty: 3 }, { optionId: "o-jelly", qty: 1 }]);
    expect(serverTotal([lineFor(menuItem, selections)])).toBe(10000 + 9000 + 2000);
    // A picked option taken once carries no quantity key in the cart.
    expect(Object.keys(selected[1])).not.toContain("quantity");
  });

  it("is checked against the group's minimum and maximum by count, not by distinct options", () => {
    const menuItem = item("mie");
    const saus = menuItem.modifierGroups[0];
    const tooMany: Selections = { ...defaultSelections(menuItem.modifierGroups), [groupKey([], "g-saus")]: ["o-kecap", "o-kecap", "o-sambal"] };
    expect(validateModifierSelections(menuItem, tooMany, copy)).toEqual({ [groupKey([], saus.id)]: "Pilih maksimal 2" });
  });

  it("keeps 2x and 1x of the same option on separate cart lines", () => {
    const menuItem = item("esteh");
    const once = lineFor(menuItem, toggleOption({}, [], topping(menuItem), "o-boba"));
    const twice = lineFor(menuItem, setOptionQty(toggleOption({}, [], topping(menuItem), "o-boba"), [], topping(menuItem), "o-boba", 2));
    const lines = mergeCartLine([once], { ...twice, id: undefined } as unknown as Omit<CartLine, "id">, () => "line-2");
    expect(lines.map((l) => l.quantity)).toEqual([1, 1]);
    // Reverse: the same quantity again merges.
    expect(mergeCartLine(lines, { ...twice, id: undefined } as unknown as Omit<CartLine, "id">, () => "line-3").map((l) => l.quantity)).toEqual([1, 2]);
  });

  it("names its quantity in the cart", () => {
    const menuItem = item("esteh");
    const selections = setOptionQty(toggleOption({}, [], topping(menuItem), "o-boba"), [], topping(menuItem), "o-boba", 3);
    expect(pickedTree(resolveSelectedModifierOptions(menuItem, selections)).map((n) => n.name)).toEqual(["3× Boba"]);
  });

  it("keeps its quantity when the cart is saved and restored, and drops a line with a bad or too high one", () => {
    const menuItem = item("esteh");
    const menu = { id: "db:s:dine_in", tenantId: "m", categories: [], menuItems: [menuItem] } as unknown as MenuSnapshot;
    const context = { tenantId: "m", serviceModes: ["DINE_IN" as const], menuFor: () => menu, now: 1_000_000 };
    const selections = setOptionQty(toggleOption({}, [], topping(menuItem), "o-boba"), [], topping(menuItem), "o-boba", 3);
    const cart = { tenantId: "m", serviceMode: "DINE_IN" as const, lines: [lineFor(menuItem, selections)] };
    const restored = restoreCart(serializeCart(cart, null, context.now), context);
    expect(restored?.cart.lines[0].selectedModifierOptions[0].quantity).toBe(3);

    const saved = JSON.parse(serializeCart(cart, null, context.now));
    saved.cart.lines[0].selectedModifierOptions[0].quantity = 1.5;
    expect(restoreCart(JSON.stringify(saved), context)).toBeNull();
    // Studio lowered Boba to 2x since the cart was saved: the line goes, as a removed option's would.
    const lowered = { ...menu, menuItems: [{ ...menuItem, modifierGroups: [{ ...topping(menuItem), modifierOptions: topping(menuItem).modifierOptions.map((o) => ({ ...o, maxQty: 2 })) }] }] };
    expect(restoreCart(serializeCart(cart, null, context.now), { ...context, menuFor: () => lowered })).toBeNull();
  });

  it("names the dishes it drops for changed choices when asked to keep an emptied cart, and drops nothing silently (#525 QA N3)", () => {
    const menuItem = item("esteh");
    const menu = { id: "db:s:dine_in", tenantId: "m", categories: [], menuItems: [menuItem] } as unknown as MenuSnapshot;
    const context = { tenantId: "m", serviceModes: ["DINE_IN" as const], menuFor: () => menu, now: 1_000_000 };
    const selections = setOptionQty(toggleOption({}, [], topping(menuItem), "o-boba"), [], topping(menuItem), "o-boba", 3);
    const plain = { ...lineFor(menuItem, {}), id: "line-2" };
    const cart = { tenantId: "m", serviceMode: "DINE_IN" as const, lines: [lineFor(menuItem, selections), plain] };
    const lowered = { ...menu, menuItems: [{ ...menuItem, modifierGroups: [{ ...topping(menuItem), modifierOptions: topping(menuItem).modifierOptions.map((o) => ({ ...o, maxQty: 2 })) }] }] };

    const partly = restoreCart(serializeCart(cart, null, context.now), { ...context, menuFor: () => lowered });
    expect(partly?.cart.lines.map((l) => l.id)).toEqual(["line-2"]);
    expect(partly?.dropped).toEqual(["Es Teh"]);

    const onlyBoba = { ...cart, lines: [cart.lines[0]] };
    const emptied = restoreCart(serializeCart(onlyBoba, null, context.now), { ...context, menuFor: () => lowered, keepEmpty: true });
    expect(emptied?.cart.lines).toEqual([]);
    expect(emptied?.dropped).toEqual(["Es Teh"]);
    // Reverse: a cart where every choice still fits drops nothing.
    expect(restoreCart(serializeCart(cart, null, context.now), context)?.dropped).toEqual([]);
  });
});

describe("options Studio marks as preselected (#447)", () => {
  it("are picked when the sheet opens, with the defaults below them", () => {
    const menuItem = item("mie");
    const selections = defaultSelections(menuItem.modifierGroups);
    expect(selections).toEqual({ "g-saus": ["o-kecap"], "o-kecap/g-level": ["o-pedas"] });
    // (20.000 + Kecap 1.500 + Pedas 500)
    expect(getCartLineUnitPrice(lineFor(menuItem, selections))).toBe(22000);
  });

  it("are not picked when Studio marks none", () => {
    expect(defaultSelections(item("esteh").modifierGroups)).toEqual({});
  });

  it("never pick more than the group takes", () => {
    const allDefault = optionRows.map((o) => (o.group_id === "g-saus" ? { ...o, is_default: true } : o));
    const tight = groupRows.map((g) => (g.id === "g-saus" ? { ...g, max_select: 1 } : g));
    const groupsByDish = new Map<string, TreeGroupRow[]>();
    for (const g of tight) groupsByDish.set(g.parent_dish_id, [...(groupsByDish.get(g.parent_dish_id) ?? []), g]);
    const { optionsByGroup } = rows(allDefault);
    const groups = buildModifierTree("mie", { groupsByDish, optionsByGroup }, 5).groups;
    expect(defaultSelections(groups)["g-saus"]).toEqual(["o-kecap"]);
  });
});
