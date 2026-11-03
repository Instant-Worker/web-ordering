import { describe, expect, it } from "vitest";
import { describeRange, guestRuleHint, guestRuleSentence, priceRange, rangeFromRule, ruleFromRange, ruleProblem, type PricedGroup } from "@/lib/menu/selection-rule";
import { parsePieces } from "@/lib/menu/pieces";

const copy = {
  chooseOne: "Pilih 1",
  chooseExactly: (n: number) => `Pilih ${n}`,
  chooseBetween: (a: number, b: number) => `Pilih ${a} sampai ${b}`,
  chooseAtMost: (n: number) => `Pilih maksimal ${n}`,
  required: "Wajib",
  optional: "Opsional",
};

describe("customization selection rule", () => {
  it("turns the two Studio questions into min/max", () => {
    expect(rangeFromRule({ required: true, multiple: false, atLeast: 5, atMost: 9 })).toEqual({ min: 1, max: 1 });
    expect(rangeFromRule({ required: false, multiple: false, atLeast: 1, atMost: 2 })).toEqual({ min: 0, max: 1 });
    expect(rangeFromRule({ required: false, multiple: true, atLeast: 3, atMost: 2 })).toEqual({ min: 0, max: 2 });
    expect(rangeFromRule({ required: true, multiple: true, atLeast: 2, atMost: 3 })).toEqual({ min: 2, max: 3 });
  });

  it("pulls counts that make no sense back into range", () => {
    // "Several" means at least two may be picked; the fewest required never exceeds the most allowed.
    expect(rangeFromRule({ required: true, multiple: true, atLeast: 9, atMost: 1 })).toEqual({ min: 2, max: 2 });
    expect(rangeFromRule({ required: true, multiple: true, atLeast: 0, atMost: 4 })).toEqual({ min: 1, max: 4 });
    expect(rangeFromRule({ required: false, multiple: true, atLeast: 1, atMost: 500 })).toEqual({ min: 0, max: 50 });
    expect(rangeFromRule({ required: false, multiple: true, atLeast: 1, atMost: Number.NaN })).toEqual({ min: 0, max: 2 });
  });

  // #449: counts out of range are named in Studio's words instead of being pulled in silently.
  it("names a typed count that is out of range, and says nothing for one that fits", () => {
    const some = (atLeast: number, atMost: number, required = true) => ruleProblem({ required, multiple: true, atLeast, atMost });
    expect(some(2, 3)).toBeNull();
    expect(some(0, 3, false)).toBeNull();
    expect(some(1, 51)).toBe("Paling banyak 50.");
    expect(some(1, 1)).toBe("Paling banyak harus 2 atau lebih. Untuk satu pilihan, pakai “pilih satu”.");
    expect(some(1, 0, false)).toBe("Paling banyak harus 2 atau lebih. Untuk satu pilihan, pakai “pilih satu”.");
    expect(some(0, 3)).toBe("Paling sedikit harus 1 atau lebih.");
    expect(some(-1, 3)).toBe("Paling sedikit harus 1 atau lebih.");
    expect(some(3, 2)).toBe("Paling sedikit tidak boleh lebih dari paling banyak.");
    // A rule without counts has nothing to check.
    expect(ruleProblem({ required: true, multiple: false, atLeast: 9, atMost: 0 })).toBeNull();
  });

  it("reads a stored min/max back into the same answers", () => {
    for (const [min, max] of [[0, 1], [1, 1], [0, 3], [1, 3], [2, 2], [2, 5]]) {
      expect(rangeFromRule(ruleFromRange(min, max))).toEqual({ min, max });
    }
  });

  it("says the rule in words for Studio and for guests", () => {
    expect(describeRange(1, 1)).toBe("Wajib pilih satu");
    expect(describeRange(0, 1)).toBe("Boleh dilewati, pilih satu");
    expect(describeRange(0, 2)).toBe("Boleh pilih beberapa, paling banyak 2");
    expect(describeRange(2, 2)).toBe("Wajib pilih 2");
    expect(describeRange(1, 3)).toBe("Wajib pilih 1 sampai 3");
    expect(guestRuleSentence(1, 1, copy)).toBe("“Pilih 1”, ditandai Wajib. Tamu harus memilih dulu sebelum menambah ke keranjang.");
    expect(guestRuleSentence(0, 2, copy)).toBe("“Pilih maksimal 2”, ditandai Opsional. Tamu boleh melewatinya.");
    expect(guestRuleHint(1, 1, copy)).toBe("Pilih 1");
    expect(guestRuleHint(0, 1, copy)).toBe("Pilih 1");
    expect(guestRuleHint(0, 2, copy)).toBe("Pilih maksimal 2");
    expect(guestRuleHint(2, 2, copy)).toBe("Pilih 2");
    expect(guestRuleHint(1, 3, copy)).toBe("Pilih 1 sampai 3");
  });
});

describe("guest price range", () => {
  const sugar = { minSelect: 1, maxSelect: 1, options: [{ priceDelta: 0 }, { priceDelta: 0 }, { priceDelta: 0 }] };
  const topping = { minSelect: 0, maxSelect: 2, options: [{ priceDelta: 6_000 }, { priceDelta: 8_000 }, { priceDelta: 5_000 }] };

  it("is the base price when there are no choices", () => {
    expect(priceRange(22_000, [])).toEqual({ min: 22_000, max: 22_000 });
  });

  it("adds optional extras only to the dearest price, up to the group's limit", () => {
    expect(priceRange(22_000, [sugar, topping])).toEqual({ min: 22_000, max: 36_000 });
  });

  it("always counts the required picks, cheapest for the low end and dearest for the high end", () => {
    const size = { minSelect: 1, maxSelect: 1, options: [{ priceDelta: 0 }, { priceDelta: 5_000 }, { priceDelta: 9_000 }] };
    const sides = { minSelect: 2, maxSelect: 2, options: [{ priceDelta: 3_000 }, { priceDelta: 4_000 }, { priceDelta: 1_000 }] };
    expect(priceRange(30_000, [size, sides])).toEqual({ min: 34_000, max: 46_000 });
  });

  it("uses discounts on optional choices only for the cheapest price, and never goes below zero", () => {
    const noCup = { minSelect: 0, maxSelect: 1, options: [{ priceDelta: -2_000 }] };
    expect(priceRange(20_000, [noCup])).toEqual({ min: 18_000, max: 20_000 });
    expect(priceRange(1_000, [noCup])).toEqual({ min: 0, max: 1_000 });
  });

  it("counts an option taken more than once, up to the group's maximum (#526)", () => {
    const extra = { minSelect: 0, maxSelect: 3, options: [{ priceDelta: 5_000, maxQty: 2 }, { priceDelta: 1_500, maxQty: 3 }] };
    // Three picks at most: the dearest option twice and the next once.
    expect(priceRange(20_000, [extra])).toEqual({ min: 20_000, max: 31_500 });
    const once = { minSelect: 0, maxSelect: 3, options: [{ priceDelta: 5_000 }, { priceDelta: 1_500 }] };
    expect(priceRange(20_000, [once])).toEqual({ min: 20_000, max: 26_500 });
    // A required group of two can be filled with the same cheap option twice.
    const required = { minSelect: 2, maxSelect: 2, options: [{ priceDelta: 1_000, maxQty: 2 }, { priceDelta: 4_000 }] };
    expect(priceRange(10_000, [required])).toEqual({ min: 12_000, max: 15_000 });
  });

  // Sisa #526 dari review #723 (temuan 1): ringkasan harga Studio masih menghitung pilihan yang
  // menunya dimatikan. Tamu tidak pernah melihatnya (`buildModifierTree` membuang `is_available ===
  // false`), jadi rentang yang dijanjikan ke staf tidak bisa dicapai tamu. Kasus pertama gagal di
  // origin/main (keluarannya di badan PR draft) dan dinyalakan oleh perbaikannya; `isActive` adalah
  // `childIsActive` pada `CustomizationGroup.options` (src/server/menu/service.ts:346).
  // The cast goes when `PricedGroup` carries `isActive` (#526).
  const priced = (list: unknown[]) => list as PricedGroup[];

  it.skip("ignores a switched-off option when pricing the guest range (#526)", () => {
    // A discount nobody can pick must not lower the low end.
    const off = priced([{ minSelect: 0, maxSelect: 1, options: [{ priceDelta: -3_000, maxQty: 1, isActive: false }] }]);
    expect(priceRange(20_000, off)).toEqual({ min: 20_000, max: 20_000 });
    // The dearest switched-off extra is out; the one a guest can pick is still counted.
    const mixed = priced([{ minSelect: 0, maxSelect: 2, options: [{ priceDelta: 5_000, maxQty: 2, isActive: false }, { priceDelta: 1_000, maxQty: 1, isActive: true }] }]);
    expect(priceRange(20_000, mixed)).toEqual({ min: 20_000, max: 21_000 });
  });

  it("leaves an option with no isActive in the range, as before (#526)", () => {
    // Nothing else changes: an option that says nothing about being switched off still counts.
    const plain = priced([{ minSelect: 0, maxSelect: 2, options: [{ priceDelta: 5_000, maxQty: 1 }, { priceDelta: 1_500, maxQty: 1 }] }]);
    expect(priceRange(20_000, plain)).toEqual({ min: 20_000, max: 26_500 });
  });

  it("does not ask for more picks than a group has options", () => {
    const short = { minSelect: 3, maxSelect: 3, options: [{ priceDelta: 2_000 }] };
    expect(priceRange(10_000, [short])).toEqual({ min: 12_000, max: 12_000 });
  });
});

describe("stock quantities typed by staff", () => {
  it("reads whole pieces, with a dot grouping thousands", () => {
    expect(parsePieces("12", "Jumlah")).toEqual({ ok: true, value: 12 });
    expect(parsePieces(" 5 ", "Jumlah")).toEqual({ ok: true, value: 5 });
    expect(parsePieces("1.000", "Jumlah")).toEqual({ ok: true, value: 1_000 });
    expect(parsePieces("12.500.000", "Jumlah").ok).toBe(false);
    expect(parsePieces("0", "Jumlah di rak", { allowZero: true })).toEqual({ ok: true, value: 0 });
  });

  it("refuses decimals instead of reading them as ten times more", () => {
    for (const text of ["1.5", "0.5", "1,5", "12.50", "1.0000", "-3", "", "dua"]) {
      expect(parsePieces(text, "Jumlah"), text).toMatchObject({ ok: false });
    }
    expect(parsePieces("1.5", "Jumlah")).toEqual({ ok: false, error: "Jumlah harus angka bulat tanpa koma, misalnya 12 atau 1.000." });
    expect(parsePieces("0", "Jumlah")).toEqual({ ok: false, error: "Jumlah harus lebih dari 0." });
  });
});
