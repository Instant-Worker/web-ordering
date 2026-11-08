import { describe, expect, it } from "vitest";
import { confirmOps, describeChange, editsToOps, parsePercent, formatValue, opsToEdits, parsePriceText, storeKey, tidy, type Edits } from "@/lib/menu/bulk-edits";
import type { MenuTableRow } from "@/server/menu/bulk/table";

const A = "11111111-1111-4111-8111-111111111111";
const B = "22222222-2222-4222-8222-222222222222";
const STORE = "33333333-3333-4333-8333-333333333333";
const CAT = "44444444-4444-4444-8444-444444444444";
const CAT2 = "55555555-5555-4555-8555-555555555555";

const row = (id: string, name: string, extra: Partial<MenuTableRow> = {}): MenuTableRow => ({
  id,
  name,
  nameEn: null,
  basePrice: 35000,
  isActive: true,
  sku: null,
  plu: null,
  categoryIds: [CAT],
  positions: { [CAT]: 1 },
  stores: [{ storeId: STORE, channel: "dine_in", price: null, isAvailable: true }],
  ...extra,
});
const rows = [row(A, "Latte Reguler"), row(B, "Kopi Hitam", { basePrice: 20000 })];
const byId = new Map(rows.map((r) => [r.id, r]));
const names = { categories: new Map([[CAT, "Minuman"], [CAT2, "Makanan"]]), stores: new Map([[STORE, "Tebet"]]) };

describe("price cells", () => {
  it("reads rupiah the way the import does, and refuses what is not a whole number", () => {
    expect(parsePriceText("38500")).toBe(38500);
    expect(parsePriceText("Rp 38.500")).toBe(38500);
    expect(parsePriceText("38rb")).toBe(38000);
    expect(parsePriceText("25k")).toBe(25000);
    expect(parsePriceText("0")).toBe(0);
    for (const bad of ["", "abc", "38,5", "-100", "1.5", "100000001"]) expect(parsePriceText(bad)).toBeNull();
  });
});

describe("unsaved edits", () => {
  it("drops an edit that puts a cell back to what is saved, and a row left with nothing", () => {
    const edits: Edits = { [A]: { basePrice: 35000, name: "Latte Reguler", isActive: true, sku: "", stores: { [storeKey(STORE, "dine_in")]: { price: null, isAvailable: true } } }, [B]: { basePrice: 21000 } };
    expect(tidy(edits, byId)).toEqual({ [B]: { basePrice: 21000 } });
    expect(tidy({ [A]: { categoryId: CAT } }, byId)).toEqual({});
    expect(tidy({ [A]: { categoryId: CAT2 } }, byId)).toEqual({ [A]: { categoryId: CAT2 } });
    expect(tidy({ "gone": { basePrice: 1 } }, byId)).toEqual({});
  });

  it("makes operations from only what differs, in table order, with confirmations", () => {
    const edits: Edits = {
      [B]: { sku: "", basePrice: 0, stores: { [storeKey(STORE, "dine_in")]: { price: 0, isAvailable: false } } },
      [A]: { name: "Latte", categoryId: CAT2 },
    };
    const ops = editsToOps(edits, rows, { free: new Set([`${B}|dish`, `${B}|${storeKey(STORE, "dine_in")}`]), checked: new Set([A]) });
    expect(ops).toEqual([
      { rowRef: "Latte Reguler", dishId: A, dish: { name: "Latte", categoryIds: [CAT2] }, checkConfirmed: true },
      { rowRef: "Kopi Hitam", dishId: B, dish: { sku: null, basePrice: 0 }, stores: [{ storeId: STORE, channel: "dine_in", price: 0, isAvailable: false }], freeConfirmed: ["dish", storeKey(STORE, "dine_in")] },
    ]);
  });

  it("merges the bulk bar's operations into the edits cell by cell", () => {
    const merged = opsToEdits([{ rowRef: "x", dishId: A, dish: { basePrice: 38500 }, stores: [{ storeId: STORE, channel: "dine_in", isAvailable: false }] }], { [A]: { name: "Latte" } });
    expect(merged).toEqual({ [A]: { name: "Latte", basePrice: 38500, stores: { [storeKey(STORE, "dine_in")]: { isAvailable: false } } } });
  });
});

describe("a change in words", () => {
  it("says what changed from what to what, for the review and for a screen reader", () => {
    expect(describeChange("Latte Reguler", { field: "basePrice", before: 35000, after: 38500 }, names)).toBe("Harga dasar Latte Reguler diubah dari Rp35.000 menjadi Rp38.500");
    expect(describeChange("Latte", { field: "isAvailable", storeId: STORE, channel: "dine_in", before: true, after: false }, names)).toBe("Ketersediaan Tebet dine_in Latte diubah dari Tersedia menjadi Habis");
    expect(formatValue("storePrice", null, names)).toBe("ikut harga dasar");
    expect(formatValue("categoryIds", [CAT, CAT2], names)).toBe("Minuman, Makanan");
    expect(formatValue("isActive", false, names)).toBe("Disembunyikan");
    expect(formatValue("position", { categoryId: CAT, index: 3 }, names)).toBe("nomor 3 di Minuman");
  });
});

describe("the bulk bar's inputs", () => {
  it("reads a percentage into basis points and refuses anything else", () => {
    expect(parsePercent("10")).toBe(1000);
    expect(parsePercent("10,5")).toBe(1050);
    expect(parsePercent("2.25")).toBe(225);
    for (const bad of ["", "-5", "abc", "10%", "1,234", "12345"]) expect(parsePercent(bad)).toBeNull();
  });

  it("confirms only the ticked items", () => {
    const ops = [
      { rowRef: "a", dishId: A, dish: { basePrice: 0 } },
      { rowRef: "b", dishId: B, stores: [{ storeId: STORE, channel: "dine_in", price: 0 }] },
    ];
    expect(confirmOps(ops, new Set([B]))).toEqual([ops[0], { ...ops[1], checkConfirmed: true, freeConfirmed: ["dish", storeKey(STORE, "dine_in")] }]);
  });
});
