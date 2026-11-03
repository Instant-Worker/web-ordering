import { describe, expect, it } from "vitest";
import { CART_MAX_AGE_MS, cartStorageKey, restoreCart, serializeCart } from "@/lib/ordering/cart-storage";
import type { CartLine, CartState, MenuItem, MenuSnapshot } from "@/types/ordering";

const TENANT = "m-1";
const item = (id: string, price: number, options: { id: string; price: number }[] = []): MenuItem => ({
  id, tenantId: TENANT, categoryId: "c", section: "Foods", name: id, priceRupiah: price, artworkTone: "sage", imageSrc: "/x.png", imageAlt: id,
  imageSource: "MERCHANT", hasDishPhoto: true, animationVariant: "drift", available: true,
  modifierGroups: options.length
    ? [{ id: "g", name: "Tambahan", helperText: "", minSelections: 0, maxSelections: 2, modifierOptions: options.map((o) => ({ id: o.id, name: o.id, priceDeltaRupiah: o.price })) }]
    : [],
});
const menu = (id: string, items: MenuItem[]): MenuSnapshot => ({ id, tenantId: TENANT, source: "DATABASE", categories: [], menuItems: items, featuredMenuItemIds: [], pairingRules: [] });

const line = (menuItemId: string, base: number, extra?: { optionId: string; price: number }): CartLine => ({
  id: `line-${menuItemId}`, tenantId: TENANT, menuSnapshotId: "old", menuItemId, menuItemName: menuItemId, basePriceRupiah: base, quantity: 2, note: "",
  selectedModifierOptions: extra ? [{ modifierGroupId: "g", modifierGroupName: "Tambahan", modifierOptionId: extra.optionId, modifierOptionName: extra.optionId, priceDeltaRupiah: extra.price }] : [],
});

const NOW = Date.UTC(2026, 9, 17, 5, 0, 0);
const cart: CartState = { tenantId: TENANT, serviceMode: "DINE_IN", lines: [line("nasi", 28000, { optionId: "telur", price: 4000 }), line("teh", 8000)] };
const today = menu("today", [item("nasi", 30000, [{ id: "telur", price: 5000 }]), item("teh", 8000)]);
const context = { tenantId: TENANT, serviceModes: ["DINE_IN" as const, "TAKEAWAY" as const], menuFor: () => today, now: NOW };

describe("guest cart kept in the browser (#164)", () => {
  it("brings the cart and its checkout key back after a reload, repriced from today's menu", () => {
    const restored = restoreCart(serializeCart(cart, { signature: "s", key: "k-1" }, NOW - 60_000), context);
    expect(restored?.attempt).toEqual({ signature: "s", key: "k-1" });
    expect(restored?.cart.serviceMode).toBe("DINE_IN");
    expect(restored?.cart.lines.map((l) => [l.menuItemId, l.quantity, l.basePriceRupiah, l.selectedModifierOptions[0]?.priceDeltaRupiah ?? 0, l.menuSnapshotId])).toEqual([
      ["nasi", 2, 30000, 5000, "today"],
      ["teh", 2, 8000, 0, "today"],
    ]);
  });

  it("drops lines whose dish or option left the menu, and a cart with nothing left", () => {
    const gone = menu("today", [item("nasi", 28000, [])]);
    const restored = restoreCart(serializeCart(cart, null, NOW), { ...context, menuFor: () => gone });
    expect(restored).toBeNull();
    const onlyTea = restoreCart(serializeCart(cart, null, NOW), { ...context, menuFor: () => menu("t", [item("teh", 9000)]) });
    expect(onlyTea?.cart.lines.map((l) => [l.menuItemId, l.basePriceRupiah])).toEqual([["teh", 9000]]);
  });

  it("ignores a cart from another merchant, an old one, a damaged one, or one with a fractional price", () => {
    expect(restoreCart(serializeCart({ ...cart, tenantId: "m-2" }, null, NOW), context)).toBeNull();
    expect(restoreCart(serializeCart(cart, null, NOW - CART_MAX_AGE_MS - 1), context)).toBeNull();
    expect(restoreCart("{not json", context)).toBeNull();
    expect(restoreCart(null, context)).toBeNull();
    expect(restoreCart(JSON.stringify({ v: 99, savedAt: NOW, cart }), context)).toBeNull();
    const fractional = { ...cart, lines: [{ ...cart.lines[1], basePriceRupiah: 8000.5 }] };
    expect(restoreCart(serializeCart(fractional, null, NOW), context)).toBeNull();
  });

  it("drops a line whose group now takes fewer or more picks, and keeps one that still fits (#526)", () => {
    const pick = (optionId: string) => ({ modifierGroupId: "g", modifierGroupName: "Tambahan", modifierOptionId: optionId, modifierOptionName: optionId, priceDeltaRupiah: 1000 });
    const two = { ...line("nasi", 28000), selectedModifierOptions: [pick("telur"), pick("kerupuk")] };
    const one = { ...line("teh", 8000), selectedModifierOptions: [pick("es")] };
    const stored = serializeCart({ ...cart, lines: [two, one] }, null, NOW);
    const group = (id: string, min: number, max: number, ids: string[]) => ({
      id: "g", name: "Tambahan", helperText: "", minSelections: min, maxSelections: max, modifierOptions: ids.map((o) => ({ id: o, name: o, priceDeltaRupiah: 1000 })),
    });
    // Studio lowered the group from "pilih 2" to "pilih 1": the two-pick line goes, the one-pick line stays.
    const lowered = menu("m", [{ ...item("nasi", 28000), modifierGroups: [group("g", 0, 1, ["telur", "kerupuk"])] }, { ...item("teh", 8000), modifierGroups: [group("g", 0, 1, ["es"])] }]);
    const restored = restoreCart(stored, { ...context, menuFor: () => lowered, keepEmpty: true });
    expect(restored?.cart.lines.map((l) => l.menuItemId)).toEqual(["teh"]);
    expect(restored?.dropped).toEqual(["nasi"]);
    // The group still takes two: nothing is dropped, nothing is announced.
    const same = menu("m", [{ ...item("nasi", 28000), modifierGroups: [group("g", 0, 2, ["telur", "kerupuk"])] }, { ...item("teh", 8000), modifierGroups: [group("g", 0, 2, ["es"])] }]);
    const kept = restoreCart(stored, { ...context, menuFor: () => same, keepEmpty: true });
    expect(kept?.cart.lines.map((l) => l.menuItemId)).toEqual(["nasi", "teh"]);
    expect(kept?.dropped).toEqual([]);
    // A group that became required drops a line saved without a pick.
    const required = menu("m", [{ ...item("nasi", 28000), modifierGroups: [group("g", 1, 2, ["telur", "kerupuk"])] }, item("teh", 8000)]);
    const bare = serializeCart({ ...cart, lines: [line("nasi", 28000)] }, null, NOW);
    expect(restoreCart(bare, { ...context, menuFor: () => required, keepEmpty: true })?.dropped).toEqual(["nasi"]);
  });

  it("moves a cart to the first service mode when its own is no longer offered", () => {
    const restored = restoreCart(serializeCart({ ...cart, serviceMode: "DINE_IN" }, null, NOW), { ...context, serviceModes: ["TAKEAWAY"] });
    expect(restored?.cart.serviceMode).toBe("TAKEAWAY");
  });

  it("keeps one cart per merchant, store and table", () => {
    expect(cartStorageKey("m", "s", "t3")).not.toBe(cartStorageKey("m", "s", null));
    expect(cartStorageKey("m", "s", undefined)).toBe(cartStorageKey("m", "s", null));
  });
});

describe("sameCartLines (#390 review)", () => {
  it("compares lines by id and content, whatever their order or the order of their fields", async () => {
    const { sameCartLines } = await import("@/lib/ordering/cart-storage");
    const a = { id: "1", tenantId: "t", menuSnapshotId: "m", menuItemId: "d1", menuItemName: "Kopi", basePriceRupiah: 20_000, quantity: 1, selectedModifierOptions: [], note: "" };
    const b = { id: "2", tenantId: "t", menuSnapshotId: "m", menuItemId: "d2", menuItemName: "Teh", basePriceRupiah: 8_000, quantity: 2, selectedModifierOptions: [], note: "" };
    const reordered = { note: "", quantity: 1, selectedModifierOptions: [], basePriceRupiah: 20_000, menuItemName: "Kopi", menuItemId: "d1", menuSnapshotId: "m", tenantId: "t", id: "1" };
    expect(sameCartLines([a, b], [b, reordered])).toBe(true);
    expect(sameCartLines([a, b], [a, { ...b, quantity: 3 }])).toBe(false);
    expect(sameCartLines([a], [a, b])).toBe(false);
  });
});

describe("the ids a tab remembers (#514)", () => {
  const ids = (n: number, from = 0) => Array.from({ length: n }, (_, i) => ({ id: `line-${from + i}` }) as CartLine);

  it("keeps the newest KNOWN_IDS_MAX ids and lets the oldest fall off, the trade-off named on the constant", async () => {
    const { KNOWN_IDS_MAX, rememberLineIds } = await import("@/lib/ordering/cart-storage");
    const known = rememberLineIds(rememberLineIds([], ids(KNOWN_IDS_MAX)), ids(5, KNOWN_IDS_MAX));
    expect(known).toHaveLength(KNOWN_IDS_MAX);
    expect(known).not.toContain("line-0");
    expect(known.at(-1)).toBe(`line-${KNOWN_IDS_MAX + 4}`);
  });

  it("does not drop an id that is still in the cart, however many others came after it", async () => {
    const { KNOWN_IDS_MAX, rememberLineIds } = await import("@/lib/ordering/cart-storage");
    let known = rememberLineIds([], ids(1));
    known = rememberLineIds(known, ids(KNOWN_IDS_MAX, 1));
    // line-0 is still in this tab's cart: remembering the cart again moves it to the newest end.
    known = rememberLineIds(known, ids(1));
    expect(known).toContain("line-0");
    expect(known).toHaveLength(KNOWN_IDS_MAX);
  });

  it("brings back a line the other tab removed long ago once its id fell off the cap, and a second removal takes it out again", async () => {
    const { KNOWN_IDS_MAX, rememberLineIds } = await import("@/lib/ordering/cart-storage");
    const { adoptOtherTabCart } = await import("@/lib/ordering/cart-storage");
    const known = rememberLineIds(rememberLineIds([], ids(1)), ids(KNOWN_IDS_MAX, 1));
    expect(known).not.toContain("line-0");
    const stale = ids(1);
    // The other tab removed line-0 but no longer remembers it: this tab's copy comes back (the named trade-off).
    expect(adoptOtherTabCart(stale, [], new Set(known)).map((l) => l.id)).toEqual(["line-0"]);
    // Removed here as well, it stays gone.
    expect(adoptOtherTabCart([], [], new Set(known))).toEqual([]);
  });
});
