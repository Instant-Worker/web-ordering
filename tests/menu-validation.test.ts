import { describe, expect, it } from "vitest";
import {
  isUuid,
  moveInOrder,
  parseCode,
  parseMaxQty,
  parseName,
  parseOptionalName,
  parseOptionalText,
  parseRupiah,
  readEnglishField,
  parseSelectionRange,
} from "@/server/menu/validation";

describe("parseRupiah", () => {
  it.each([
    ["25000", 25000],
    ["25.000", 25000],
    ["Rp 25.000", 25000],
    ["rp25000", 25000],
    ["1.250.000", 1250000],
    ["0", 0],
    [" 18000 ", 18000],
  ])("reads %j as %i rupiah", (input, expected) => {
    expect(parseRupiah(input)).toEqual({ ok: true, value: expected });
  });

  it.each(["", "25,5", "25.5", "25.00", "1.25.000", "abc", "25 ribu", "1e5"])("refuses %j", (input) => {
    expect(parseRupiah(input).ok).toBe(false);
  });

  it("refuses negative amounts unless allowed, for option discounts", () => {
    expect(parseRupiah("-5000").ok).toBe(false);
    expect(parseRupiah("-5.000", { allowNegative: true })).toEqual({ ok: true, value: -5000 });
    expect(parseRupiah("-0", { allowNegative: true })).toEqual({ ok: true, value: 0 });
  });

  it("refuses amounts above the cap", () => {
    expect(parseRupiah("100.000.000").ok).toBe(true);
    expect(parseRupiah("100.000.001").ok).toBe(false);
    // The message names the limit the quick-add field says too (#422).
    expect(parseRupiah("999.999.999")).toEqual({ ok: false, error: "Harga terlalu besar. Paling tinggi Rp100.000.000." });
    expect(parseRupiah("99999999999999999999").ok).toBe(false);
  });
});

describe("parseSelectionRange", () => {
  it("accepts optional and required groups", () => {
    expect(parseSelectionRange("0", "1")).toEqual({ ok: true, value: { min: 0, max: 1 } });
    expect(parseSelectionRange("1", "1")).toEqual({ ok: true, value: { min: 1, max: 1 } });
    expect(parseSelectionRange("2", "5")).toEqual({ ok: true, value: { min: 2, max: 5 } });
  });

  it.each([
    ["2", "1"],
    ["0", "0"],
    ["-1", "1"],
    ["a", "1"],
    ["0", "51"],
    ["1.5", "2"],
  ])("refuses min %j max %j", (min, max) => {
    expect(parseSelectionRange(min, max).ok).toBe(false);
  });
});

describe("text fields", () => {
  it("trims and collapses names, and requires one", () => {
    expect(parseName("  Es   Kopi Susu ")).toEqual({ ok: true, value: "Es Kopi Susu" });
    expect(parseName("   ").ok).toBe(false);
    expect(parseName("x".repeat(121)).ok).toBe(false);
  });

  it("treats an empty SKU as none and refuses spaces", () => {
    expect(parseCode("", "SKU")).toEqual({ ok: true, value: null });
    expect(parseCode("KOPI-01", "SKU")).toEqual({ ok: true, value: "KOPI-01" });
    expect(parseCode("KOPI 01", "SKU").ok).toBe(false);
  });

  it("defaults max quantity to 1", () => {
    expect(parseMaxQty("")).toEqual({ ok: true, value: 1 });
    expect(parseMaxQty("3")).toEqual({ ok: true, value: 3 });
    expect(parseMaxQty("0").ok).toBe(false);
    expect(parseMaxQty("10")).toEqual({ ok: true, value: 10 });
    // A guest takes an option at most 10 times, so Studio no longer saves more (ORD-13).
    expect(parseMaxQty("11")).toEqual({ ok: false, error: "Jumlah maksimal per pilihan harus 1 sampai 10." });
    expect(parseMaxQty("99").ok).toBe(false);
    expect(parseMaxQty("100").ok).toBe(false);
  });

  it("recognises uuids only", () => {
    expect(isUuid("4e0d0000-0000-4000-8000-000000000001")).toBe(true);
    expect(isUuid("1 OR 1=1")).toBe(false);
    expect(isUuid("")).toBe(false);
  });
});

describe("moveInOrder", () => {
  it("swaps with the neighbour", () => {
    expect(moveInOrder(["a", "b", "c"], "b", "up")).toEqual(["b", "a", "c"]);
    expect(moveInOrder(["a", "b", "c"], "b", "down")).toEqual(["a", "c", "b"]);
  });

  it("leaves the order alone at either end or for an unknown id", () => {
    expect(moveInOrder(["a", "b"], "a", "up")).toEqual(["a", "b"]);
    expect(moveInOrder(["a", "b"], "b", "down")).toEqual(["a", "b"]);
    expect(moveInOrder(["a", "b"], "z", "up")).toEqual(["a", "b"]);
  });
});

describe("English menu fields", () => {
  it("reads an optional English name like the Indonesian one, empty as none", () => {
    expect(parseOptionalName("  Iced   palm sugar latte ", "Nama (English)")).toEqual({ ok: true, value: "Iced palm sugar latte" });
    expect(parseOptionalName("   ", "Nama (English)")).toEqual({ ok: true, value: null });
    expect(parseOptionalName("", "Nama (English)")).toEqual({ ok: true, value: null });
  });

  it("refuses an English name over the Indonesian limit", () => {
    expect(parseOptionalName("a".repeat(120), "Nama (English)").ok).toBe(true);
    expect(parseOptionalName("a".repeat(121), "Nama (English)")).toEqual({
      ok: false,
      error: "Nama (English) maksimal 120 karakter.",
    });
  });

  it("holds an English description to the Indonesian description limit", () => {
    expect(parseOptionalText("b".repeat(1000), 1000, "Deskripsi (English)").ok).toBe(true);
    expect(parseOptionalText("b".repeat(1001), 1000, "Deskripsi (English)").ok).toBe(false);
  });
});

describe("readEnglishField: keep and clear rules for Studio's English fields", () => {
  const form = (fields: Record<string, string>) => {
    const data = new FormData();
    for (const [key, value] of Object.entries(fields)) data.set(key, value);
    return data;
  };
  const read = (fields: Record<string, string>, max?: number) => readEnglishField(form(fields), "nameEn", "Nama (English)", max);

  it("keeps what is saved when the form has no such field", () => {
    expect(read({})).toEqual({ ok: true, value: undefined });
  });

  it("keeps what is saved when the field is posted as the form showed it, empty included", () => {
    // The blocker in review 5434344327: an option form rendered empty must not erase the dish's English name.
    expect(read({ nameEn: "", nameEnShown: "" })).toEqual({ ok: true, value: undefined });
    expect(read({ nameEn: "  Oxtail   Soup ", nameEnShown: "Oxtail Soup" })).toEqual({ ok: true, value: undefined });
  });

  it("clears the English name when the merchant empties a field that showed one", () => {
    expect(read({ nameEn: "   ", nameEnShown: "Oxtail Soup" })).toEqual({ ok: true, value: null });
  });

  it("saves a changed value, and an empty field without a marker clears as before", () => {
    expect(read({ nameEn: "Oxtail Broth", nameEnShown: "Oxtail Soup" })).toEqual({ ok: true, value: "Oxtail Broth" });
    expect(read({ nameEn: "Oxtail Soup" })).toEqual({ ok: true, value: "Oxtail Soup" });
    expect(read({ nameEn: "" })).toEqual({ ok: true, value: null });
  });

  it("refuses an over-long value even when the marker matches, and reads descriptions with their own limit", () => {
    expect(read({ nameEn: "a".repeat(121), nameEnShown: "a".repeat(121) }).ok).toBe(false);
    expect(read({ nameEn: "b".repeat(1000), nameEnShown: "" }, 1000)).toEqual({ ok: true, value: "b".repeat(1000) });
    expect(read({ nameEn: "b".repeat(1001), nameEnShown: "" }, 1000).ok).toBe(false);
  });
});
