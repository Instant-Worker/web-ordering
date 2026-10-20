// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { DishSheet, newDraft } from "@/components/counter/DishSheet";
import { indexMenu, optionSoldOut } from "@/lib/counter/cart";
import type { SnapshotDish } from "@/lib/counter/types";
import { counterCategories, isDishAvailable, markedSoldOut, onCounterMenu, type CatalogDish } from "@/server/counter/catalog";

/*
 * QA round 2, #397. An item marked "Habis" in Studio (Stok › Tandai habis switches it off on every
 * channel of the store) reads "Habis" on Counter, not "Tidak dijual"; a choice whose item the store does
 * not sell is "Habis" and cannot be picked on the item sheet; and a store that takes no item notes shows
 * no note field. The server already refused all three; the till now says so before it is sent.
 */

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const catalogDish = (over: Partial<CatalogDish> = {}): CatalogDish => ({
  id: "d1",
  name: "Teh Tarik",
  kind: "item",
  sku: null,
  plu: null,
  basePrice: 12_500,
  taxCategoryId: null,
  isActive: true,
  trackStock: false,
  qtyOnHand: null,
  autoSoldOut: true,
  lowStockAt: null,
  channelPrices: new Map(),
  categoryIds: [],
  imageUrl: null,
  openPrice: null,
  buttonColor: null,
  notSoldHere: false,
  ...over,
});

describe("sold out on Counter (#397)", () => {
  it("counts an item switched off on every channel of the store as sold out, and one off on some channels as not sold there", () => {
    const off = { price: null, isAvailable: false };
    const on = { price: null, isAvailable: true };
    expect(markedSoldOut(catalogDish({ channelPrices: new Map([["dine_in", off], ["takeaway", off]]) }), ["dine_in", "takeaway"])).toBe(true);
    expect(markedSoldOut(catalogDish({ channelPrices: new Map([["dine_in", off], ["takeaway", on]]) }), ["dine_in", "takeaway"])).toBe(false);
    expect(markedSoldOut(catalogDish(), ["dine_in", "takeaway"])).toBe(false);
    // Out of stock still counts, as before.
    expect(markedSoldOut(catalogDish({ trackStock: true, qtyOnHand: 0 }), ["takeaway"])).toBe(true);
    // A device with no channel never reads everything as sold out.
    expect(markedSoldOut(catalogDish({ channelPrices: new Map([["takeaway", off]]) }), [])).toBe(false);
  });

  // #421 (PM 20 Okt): an item the branch does not sell is off the till, not "Habis".
  it("leaves an item the branch does not sell off the till, and does not call it sold out", () => {
    const notSold = catalogDish({ notSoldHere: true, trackStock: true, qtyOnHand: 0 });
    expect(onCounterMenu(notSold)).toBe(false);
    expect(isDishAvailable(notSold, "takeaway")).toBe(false);
    expect(markedSoldOut(notSold, ["takeaway"])).toBe(false);
    // An item the branch sells and ran out of is still on the till, as "Habis".
    const ranOut = catalogDish({ channelPrices: new Map([["takeaway", { price: null, isAvailable: false }]]) });
    expect(onCounterMenu(ranOut)).toBe(true);
    expect(markedSoldOut(ranOut, ["takeaway"])).toBe(true);
    expect(onCounterMenu(catalogDish({ isActive: false }))).toBe(false);
  });
});

const dish = (over: Partial<SnapshotDish>): SnapshotDish => ({
  id: "x",
  name: "x",
  kind: "item",
  sku: null,
  taxCategoryId: null,
  imageUrl: null,
  trackStock: false,
  qtyOnHand: null,
  soldOut: false,
  price: { takeaway: 0 },
  available: { takeaway: true },
  groups: [],
  ...over,
});
const mie = dish({
  id: "mie",
  name: "Mie Goreng",
  price: { takeaway: 20_000 },
  groups: [
    {
      id: "g1",
      name: "Tambahan",
      minSelect: 0,
      maxSelect: 2,
      options: [
        { id: "o-keju", dishId: "keju", name: "Keju", isDefault: false, maxQty: 1, priceDelta: { takeaway: 5_000 } },
        { id: "o-telur", dishId: "telur", name: "Telur", isDefault: false, maxQty: 1, priceDelta: { takeaway: 4_000 } },
      ],
    },
  ],
});
const menu = indexMenu({
  menu: {
    maxQtyPerItem: 20,
    categories: [],
    dishes: [mie, dish({ id: "keju", name: "Keju", kind: "modifier", available: { takeaway: false } }), dish({ id: "telur", name: "Telur", kind: "modifier" })],
  },
} as never);

describe("the item sheet (#397)", () => {
  let root: Root;
  let host: HTMLElement;
  beforeEach(() => {
    host = document.createElement("div");
    document.body.append(host);
    root = createRoot(host);
  });
  afterEach(() => {
    act(() => root.unmount());
    document.body.innerHTML = "";
  });
  const show = (allowNotes?: boolean) =>
    act(() =>
      root.render(
        createElement(DishSheet, { index: menu, channel: "takeaway", initial: newDraft(menu, "mie"), editing: false, allowNotes, onClose: () => undefined, onSave: () => undefined }),
      ),
    );
  const option = (name: string) => [...document.querySelectorAll<HTMLButtonElement>("button.c-option")].find((b) => b.textContent?.includes(name))!;

  it("marks a choice the store does not sell 'Habis' and does not let it be picked", () => {
    expect(optionSoldOut(menu, "keju", "takeaway")).toBe(true);
    expect(optionSoldOut(menu, "telur", "takeaway")).toBe(false);
    show();
    expect(option("Keju").textContent).toContain("Habis");
    expect(option("Keju").disabled).toBe(true);
    expect(option("Telur").disabled).toBe(false);
  });

  it("shows the kitchen note only where the store takes item notes", () => {
    show(false);
    expect(document.body.textContent).not.toContain("Catatan untuk dapur");
    expect(document.querySelector("textarea")).toBeNull();
    show(true);
    expect(document.body.textContent).toContain("Catatan untuk dapur");
  });
});

// Hermes on #533 (nit): a category whose every item the branch does not sell leaves no empty chip on the till.
describe("the till's categories", () => {
  it("lists only items on the till, and drops a category left with none, keeping one that was empty to begin with", () => {
    const dishes = new Map([
      ["kopi", catalogDish({ id: "kopi" })],
      ["teh", catalogDish({ id: "teh", notSoldHere: true })],
      ["roti", catalogDish({ id: "roti", notSoldHere: true })],
    ]);
    const categories = [
      { id: "minum", name: "Minuman", sortOrder: 1, dishIds: ["kopi", "teh"] },
      { id: "makan", name: "Makanan", sortOrder: 2, dishIds: ["roti"] },
      { id: "baru", name: "Baru", sortOrder: 3, dishIds: [] },
    ];
    expect(counterCategories({ categories, dishes })).toEqual([
      { id: "minum", name: "Minuman", dishIds: ["kopi"] },
      { id: "baru", name: "Baru", dishIds: [] },
    ]);
  });
});
