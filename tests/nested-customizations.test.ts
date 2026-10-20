import { randomUUID } from "node:crypto";
import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
import { getCartTotal, repriceCartLines, resolveSelectedModifierOptions, validateModifierSelections } from "@/lib/ordering/cart";
import { restoreCart, serializeCart } from "@/lib/ordering/cart-storage";
import { getOrderingCopy } from "@/lib/ordering/copy";
import { groupKey, toggleOption } from "@/lib/ordering/customization";
import { cartItems, cartSignature } from "@/lib/ordering/guest-order";
import { localizeCartLines, localizeMenu } from "@/lib/ordering/menu-locale";
import type { Catalog, CatalogDish, CatalogGroup, CatalogOption } from "@/server/counter/catalog";
import { buildOrderLines, type ItemInput, type OptionInput } from "@/server/counter/orders";
import { buildModifierTree, type TreeGroupRow, type TreeOptionRow } from "@/server/order/menu-tree";
import { GuestOrderError, parseGuestQuoteInput } from "@/server/order/place";
import type { CartLine, MenuItem, MenuSnapshot } from "@/types/ordering";

/*
 * Customizations below the first level on the guest page (#364): the menu tree the server sends, the
 * guest's picks, and the total the page shows against the total the server prices. One menu feeds both
 * sides: the rows the guest menu is built from and the Catalog `buildOrderLines` prices orders with.
 */

const CHANNEL = "dine_in";
const copy = getOrderingCopy("id");

// Paket Hemat → Lauk (pick 1): Ayam → Potongan (pick 1): Paha → Sambal (pick 1 or 2). Minum is optional.
const dishes: { id: string; name: string; price: number; kind: "item" | "modifier" }[] = [
  { id: "paket", name: "Paket Hemat", price: 35000, kind: "item" },
  { id: "ayam", name: "Ayam", price: 0, kind: "modifier" },
  { id: "tempe", name: "Tempe", price: 0, kind: "modifier" },
  { id: "paha", name: "Paha", price: 0, kind: "modifier" },
  { id: "dada", name: "Dada", price: 0, kind: "modifier" },
  { id: "matah", name: "Sambal Matah", price: 0, kind: "modifier" },
  { id: "ijo", name: "Sambal Ijo", price: 0, kind: "modifier" },
  { id: "teh", name: "Es Teh", price: 0, kind: "modifier" },
];
const groupRows: TreeGroupRow[] = [
  { id: "g-lauk", parent_dish_id: "paket", name: "Lauk", name_en: "Protein", min_select: 1, max_select: 1 },
  { id: "g-minum", parent_dish_id: "paket", name: "Minum", name_en: null, min_select: 0, max_select: 1 },
  { id: "g-potongan", parent_dish_id: "ayam", name: "Potongan", name_en: "Cut", min_select: 1, max_select: 1 },
  { id: "g-sambal", parent_dish_id: "paha", name: "Sambal", name_en: null, min_select: 1, max_select: 2 },
];
const optionRows: TreeOptionRow[] = [
  { id: "o-ayam", group_id: "g-lauk", child_dish_id: "ayam", name: "Ayam", name_en: "Chicken", is_available: null, priceDelta: 8000 },
  { id: "o-tempe", group_id: "g-lauk", child_dish_id: "tempe", name: "Tempe", name_en: null, is_available: null, priceDelta: 0 },
  { id: "o-teh", group_id: "g-minum", child_dish_id: "teh", name: "Es Teh", name_en: null, is_available: null, priceDelta: 4000 },
  { id: "o-paha", group_id: "g-potongan", child_dish_id: "paha", name: "Paha", name_en: "Thigh", is_available: null, priceDelta: 2000 },
  { id: "o-dada", group_id: "g-potongan", child_dish_id: "dada", name: "Dada", name_en: null, is_available: null, priceDelta: 0 },
  { id: "o-matah", group_id: "g-sambal", child_dish_id: "matah", name: "Sambal Matah", name_en: null, is_available: null, priceDelta: 1000 },
  { id: "o-ijo", group_id: "g-sambal", child_dish_id: "ijo", name: "Sambal Ijo", name_en: null, is_available: null, priceDelta: 1500 },
];

const rowsWith = (overrides: { options?: TreeOptionRow[] } = {}) => {
  const groupsByDish = new Map<string, TreeGroupRow[]>();
  for (const g of groupRows) groupsByDish.set(g.parent_dish_id, [...(groupsByDish.get(g.parent_dish_id) ?? []), g]);
  const optionsByGroup = new Map<string, TreeOptionRow[]>();
  for (const o of overrides.options ?? optionRows) optionsByGroup.set(o.group_id, [...(optionsByGroup.get(o.group_id) ?? []), o]);
  return { groupsByDish, optionsByGroup };
};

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
      { id: o.id, groupId: o.group_id, childDishId: o.child_dish_id, priceDelta: o.priceDelta, isDefault: false, maxQty: 1, sortOrder: index, overrides: [] },
    ]),
  );
  return { merchantId: "m", storeId: "s", categories: [], dishes: dishMap, groups, groupsByDish, options };
}

function menuItem(maxDepth = 5): MenuItem {
  const tree = buildModifierTree("paket", rowsWith(), maxDepth);
  return {
    id: "paket", tenantId: "m", categoryId: "c", section: "Makanan", name: "Paket Hemat", priceRupiah: 35000, artworkTone: "sage", imageSrc: "",
    imageAlt: "Paket Hemat", imageSource: "MERCHANT", hasDishPhoto: false, animationVariant: "drift", available: tree.complete, modifierGroups: tree.groups,
  };
}

const lineFor = (item: MenuItem, selections: Record<string, string[]>, quantity: number): CartLine => ({
  id: "line-1", tenantId: "m", menuSnapshotId: "db:s:dine_in", menuItemId: item.id, menuItemName: item.name, basePriceRupiah: item.priceRupiah,
  quantity, note: "", selectedModifierOptions: resolveSelectedModifierOptions(item, selections),
});

/** What the guest's request becomes on the server, with the line ids `place.ts` adds. */
function asServerItems(lines: CartLine[]): ItemInput[] {
  type Sent = { optionId: string; qty: number; options?: Sent[] };
  const withIds = (list: Sent[] | undefined): OptionInput[] | undefined =>
    list?.map((option) => ({ id: randomUUID(), optionId: option.optionId, qty: option.qty, options: withIds(option.options) }));
  return cartItems(lines).map((item) => ({ id: randomUUID(), dishId: item.dishId, qty: item.qty, options: withIds(item.options as Sent[]) }));
}

function serverTotal(lines: CartLine[]): number {
  const built = buildOrderLines(catalog(), CHANNEL, asServerItems(lines), { offline: false, maxDepth: 5, allowNotes: true, allowOpenPrice: false });
  return built.reduce((sum, line) => sum + line.lineTotal, 0);
}

/** Picks options in order, the way taps on the sheet would. */
function pick(item: MenuItem, taps: { path: string[]; groupId: string; optionId: string }[]): Record<string, string[]> {
  let selections: Record<string, string[]> = {};
  for (const tap of taps) {
    const group = findGroup(item, tap.path, tap.groupId);
    selections = toggleOption(selections, tap.path, group, tap.optionId);
  }
  return selections;
}

function findGroup(item: MenuItem, path: string[], groupId: string) {
  let groups = item.modifierGroups;
  for (const optionId of path) {
    groups = groups.flatMap((g) => g.modifierOptions).find((o) => o.id === optionId)?.modifierGroups ?? [];
  }
  const group = groups.find((g) => g.id === groupId);
  if (!group) throw new Error(`no group ${groupId} under ${path.join("/")}`);
  return group;
}

const threeLevels = [
  { path: [], groupId: "g-lauk", optionId: "o-ayam" },
  { path: ["o-ayam"], groupId: "g-potongan", optionId: "o-paha" },
  { path: ["o-ayam", "o-paha"], groupId: "g-sambal", optionId: "o-matah" },
  { path: ["o-ayam", "o-paha"], groupId: "g-sambal", optionId: "o-ijo" },
  { path: [], groupId: "g-minum", optionId: "o-teh" },
];

describe("the guest menu's customization tree (#364)", () => {
  it("carries each option's own groups, level by level", () => {
    const item = menuItem();
    const lauk = item.modifierGroups[0];
    expect(lauk).toMatchObject({ id: "g-lauk", name: "Lauk", nameEn: "Protein", minSelections: 1, maxSelections: 1 });
    const ayam = lauk.modifierOptions[0];
    expect(ayam.modifierGroups?.map((g) => g.name)).toEqual(["Potongan"]);
    const paha = ayam.modifierGroups![0].modifierOptions[0];
    expect(paha).toMatchObject({ id: "o-paha", priceDeltaRupiah: 2000 });
    expect(paha.modifierGroups?.[0].modifierOptions.map((o) => [o.name, o.priceDeltaRupiah])).toEqual([["Sambal Matah", 1000], ["Sambal Ijo", 1500]]);
    // An option with nothing below it carries no key, so a menu without levels is the same JSON as before.
    expect(Object.keys(lauk.modifierOptions[1])).not.toContain("modifierGroups");
    expect(item.available).toBe(true);
  });

  it("leaves out an option whose required group lies past the depth the guest may send", () => {
    // With two levels Paha's Sambal (level 3, required) cannot be sent, so Paha cannot be ordered; Dada can.
    const item = menuItem(2);
    const potongan = item.modifierGroups[0].modifierOptions[0].modifierGroups![0];
    expect(potongan.modifierOptions.map((o) => o.name)).toEqual(["Dada"]);
    expect(potongan.modifierOptions[0].modifierGroups).toBeUndefined();
  });

  it("leaves out an option whose required group has too few options left, and marks the dish sold out when nothing is left", () => {
    const noSambal = optionRows.map((o) => (o.group_id === "g-sambal" ? { ...o, is_available: false } : o));
    const tree = buildModifierTree("paket", rowsWith({ options: noSambal }), 5);
    expect(tree.groups[0].modifierOptions[0].modifierGroups![0].modifierOptions.map((o) => o.name)).toEqual(["Dada"]);
    expect(tree.complete).toBe(true);

    const nothing = optionRows.filter((o) => o.group_id !== "g-lauk");
    expect(buildModifierTree("paket", rowsWith({ options: nothing }), 5).complete).toBe(false);
  });
});

describe("nested picks on the guest page (#364)", () => {
  it("prices three levels the way the server does", () => {
    const item = menuItem();
    const line = lineFor(item, pick(item, threeLevels), 2);
    // (35.000 + Ayam 8.000 + Paha 2.000 + Matah 1.000 + Ijo 1.500 + Es Teh 4.000) x 2
    expect(getCartTotal([line])).toBe(103000);
    expect(serverTotal([line])).toBe(getCartTotal([line]));
  });

  it("sends each pick under the option it belongs to, and no options key where there is nothing below", () => {
    const item = menuItem();
    const [sent] = cartItems([lineFor(item, pick(item, threeLevels), 1)]);
    expect(sent.options).toEqual([
      { optionId: "o-ayam", qty: 1, options: [{ optionId: "o-paha", qty: 1, options: [{ optionId: "o-matah", qty: 1 }, { optionId: "o-ijo", qty: 1 }] }] },
      { optionId: "o-teh", qty: 1 },
    ]);
  });

  it("blocks a missing required choice at level 2 with the same message as level 1, and the server refuses it too", () => {
    const item = menuItem();
    const selections = pick(item, [{ path: [], groupId: "g-lauk", optionId: "o-ayam" }]);
    expect(validateModifierSelections(item, selections, copy)).toEqual({ [groupKey(["o-ayam"], "g-potongan")]: "Pilih 1" });

    const deeper = pick(item, threeLevels.slice(0, 2));
    expect(validateModifierSelections(item, deeper, copy)).toEqual({ [groupKey(["o-ayam", "o-paha"], "g-sambal")]: "Pilih minimal 1" });
    expect(() => serverTotal([lineFor(item, deeper, 1)])).toThrow("Paha: pilih 1 sampai 2 untuk Sambal.");
  });

  it("clears an option's choices below it when the option is deselected or replaced", () => {
    const item = menuItem();
    const full = pick(item, threeLevels);
    const replaced = toggleOption(full, [], item.modifierGroups[0], "o-tempe");
    expect(replaced).toEqual({ "g-lauk": ["o-tempe"], "g-minum": ["o-teh"] });
    expect(validateModifierSelections(item, replaced, copy)).toEqual({});
    expect(serverTotal([lineFor(item, replaced, 1)])).toBe(35000 + 4000);

    // Deselecting Paha in a group that takes one keeps Ayam and clears only Paha's Sambal.
    const potongan = item.modifierGroups[0].modifierOptions[0].modifierGroups![0];
    const swapped = toggleOption(full, ["o-ayam"], potongan, "o-dada");
    expect(swapped[groupKey(["o-ayam", "o-paha"], "g-sambal")]).toBeUndefined();
    expect(swapped[groupKey(["o-ayam"], "g-potongan")]).toEqual(["o-dada"]);
  });

  it("makes a different cart of a different pick below level 1", () => {
    const item = menuItem();
    const a = lineFor(item, pick(item, threeLevels), 1);
    const b = lineFor(item, pick(item, threeLevels.filter((t) => t.optionId !== "o-ijo")), 1);
    expect(cartSignature("DINE_IN", [a])).not.toBe(cartSignature("DINE_IN", [b]));
  });
});

describe("a nested cart after a reload, a language switch or a new menu (#364)", () => {
  const item = menuItem();
  const menu: MenuSnapshot = { id: "db:s:dine_in", tenantId: "m", source: "DATABASE", categories: [], menuItems: [item], featuredMenuItemIds: [], pairingRules: [] };
  const line = lineFor(item, pick(item, threeLevels), 1);
  const context = { tenantId: "m", serviceModes: ["DINE_IN" as const], menuFor: () => menu, now: 1_000_000 };

  it("restores the nested picks and drops a line whose nested option left the menu", () => {
    const raw = serializeCart({ tenantId: "m", serviceMode: "DINE_IN", lines: [line] }, null, 999_000);
    expect(restoreCart(raw, context)?.cart.lines[0].selectedModifierOptions).toEqual(line.selectedModifierOptions);

    const withoutIjo: MenuItem = menuItem();
    const sambal = withoutIjo.modifierGroups[0].modifierOptions[0].modifierGroups![0].modifierOptions[0].modifierGroups![0];
    sambal.modifierOptions = sambal.modifierOptions.filter((o) => o.id !== "o-ijo");
    expect(restoreCart(raw, { ...context, menuFor: () => ({ ...menu, menuItems: [withoutIjo] }) })).toBeNull();
  });

  it("still restores a cart saved before options had parents", () => {
    const old = { ...line, selectedModifierOptions: [{ modifierGroupId: "g-minum", modifierGroupName: "Minum", modifierOptionId: "o-teh", modifierOptionName: "Es Teh", priceDeltaRupiah: 4000 }] };
    const lauk = { modifierGroupId: "g-lauk", modifierGroupName: "Lauk", modifierOptionId: "o-tempe", modifierOptionName: "Tempe", priceDeltaRupiah: 0 };
    const raw = serializeCart({ tenantId: "m", serviceMode: "DINE_IN", lines: [{ ...old, selectedModifierOptions: [lauk, ...old.selectedModifierOptions] }] }, null, 999_000);
    expect(restoreCart(raw, context)?.cart.lines[0].selectedModifierOptions.map((o) => o.modifierOptionId)).toEqual(["o-tempe", "o-teh"]);
  });

  it("reprices and renames nested options from the menu by their place in the tree", () => {
    const cheaper = menuItem();
    cheaper.modifierGroups[0].modifierOptions[0].modifierGroups![0].modifierOptions[0].priceDeltaRupiah = 500;
    const [repriced] = repriceCartLines([line], { ...menu, menuItems: [cheaper] });
    expect(repriced.selectedModifierOptions.find((o) => o.modifierOptionId === "o-paha")?.priceDeltaRupiah).toBe(500);

    const en = localizeMenu(menu, "en");
    const [renamed] = localizeCartLines([line], en);
    expect(renamed.selectedModifierOptions.map((o) => o.modifierOptionName)).toEqual(["Chicken", "Thigh", "Sambal Matah", "Sambal Ijo", "Es Teh"]);
    expect(en.menuItems[0].modifierGroups[0].modifierOptions[0].modifierGroups?.[0].name).toBe("Cut");
  });
});

describe("how deep a guest order may go (#364)", () => {
  const nest = (levels: number): unknown => {
    let options: unknown[] | undefined;
    for (let level = levels; level >= 1; level -= 1) options = [{ optionId: randomUUID(), ...(options ? { options } : {}) }];
    return { channel: "dine_in", items: [{ dishId: randomUUID(), qty: 1, options }] };
  };

  it("takes five levels, the schema's default depth, and refuses a sixth", () => {
    expect(() => parseGuestQuoteInput(nest(5))).not.toThrow();
    expect(() => parseGuestQuoteInput(nest(6))).toThrow(GuestOrderError);
  });
});
