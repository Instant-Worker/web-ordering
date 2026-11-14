import { describe, expect, it } from "vitest";
import { loadCartDraft, saveCartDraft } from "@/lib/counter/cart-draft";
import type { CartLine } from "@/lib/counter/cart";

function memory(): Storage {
  const data = new Map<string, string>();
  return { getItem: (k) => data.get(k) ?? null, setItem: (k, v) => void data.set(k, v), removeItem: (k) => void data.delete(k), clear: () => data.clear(), key: () => null, get length() { return data.size; } };
}
const line = (key: string, dishId: string, qty = 1): CartLine => ({ key, dishId, qty, note: "", picks: [] });

describe("Counter cart draft (#1395)", () => {
  it("gives the cart back after a reload", () => {
    const s = memory();
    saveCartDraft("d1", { lines: [line("a", "x", 2)], channel: "dine_in", tableId: "t1" }, s);
    expect(loadCartDraft("d1", () => true, ["takeaway", "dine_in"], s)).toEqual({ lines: [line("a", "x", 2)], channel: "dine_in", tableId: "t1" });
  });
  it("drops dishes the menu lost, and an empty result is no draft", () => {
    const s = memory();
    saveCartDraft("d1", { lines: [line("a", "x"), line("b", "y")], channel: "takeaway", tableId: "" }, s);
    expect(loadCartDraft("d1", (id) => id === "y", ["takeaway"], s)?.lines.map((l) => l.dishId)).toEqual(["y"]);
    expect(loadCartDraft("d1", () => false, ["takeaway"], s)).toBeNull();
  });
  it("forgets an emptied cart, a channel the store no longer sells and a broken value", () => {
    const s = memory();
    saveCartDraft("d1", { lines: [line("a", "x")], channel: "dine_in", tableId: "" }, s);
    expect(loadCartDraft("d1", () => true, ["takeaway"], s)?.channel).toBe("takeaway");
    saveCartDraft("d1", { lines: [], channel: "takeaway", tableId: "" }, s);
    expect(loadCartDraft("d1", () => true, ["takeaway"], s)).toBeNull();
    s.setItem("servana.counter.cart.d1", "{nope");
    expect(loadCartDraft("d1", () => true, ["takeaway"], s)).toBeNull();
  });
  it("refuses lines the cart code could not read, so a bad draft never blanks the till", () => {
    const s = memory();
    const good = line("a", "x");
    const draft = (lines: unknown[]) => s.setItem("servana.counter.cart.d1", JSON.stringify({ lines, channel: "takeaway", tableId: "" }));
    draft([{ ...good, note: undefined }, { ...good, picks: [null] }, { ...good, picks: [{ optionId: "o", qty: 1, picks: [{ optionId: 3 }] }] }, { ...good, price: "9" }, good]);
    expect(loadCartDraft("d1", () => true, ["takeaway"], s)?.lines).toEqual([good]);
    draft([{ ...good, picks: [{ optionId: "o", qty: 1, picks: [] }], price: 12_000 }]);
    expect(loadCartDraft("d1", () => true, ["takeaway"], s)?.lines).toHaveLength(1);
  });
  it("keeps carts of two devices apart", () => {
    const s = memory();
    saveCartDraft("d1", { lines: [line("a", "x")], channel: "takeaway", tableId: "" }, s);
    expect(loadCartDraft("d2", () => true, ["takeaway"], s)).toBeNull();
  });
});
