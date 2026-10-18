import { describe, expect, it } from "vitest";
import { parseCsvPrice, parseCsvRows, parseMenuCsv } from "@/server/menu/csv-draft";
import { priceNeedsConfirmation } from "@/server/menu/draft";

describe("menu from a CSV file (#159)", () => {
  it("reads an Indonesian Excel export: semicolons, BOM, quotes and a header in any order", () => {
    const csv = '﻿Kategori;Nama;Harga;Keterangan\r\nRice;Chicken Sambal Matah;"Rp 45.000";\r\nRice;"Dory ""Mentai""";42000;Saus mentai\r\n;Air Mineral;8rb;\r\n';
    const result = parseMenuCsv(csv);
    expect(result).toEqual({
      ok: true,
      value: {
        dishes: [
          { category: "Rice", name: "Chicken Sambal Matah", description: null, price: 45000, groups: [] },
          { category: "Rice", name: 'Dory "Mentai"', description: "Saus mentai", price: 42000, groups: [] },
          { category: null, name: "Air Mineral", description: null, price: 8000, groups: [] },
        ],
      },
    });
  });

  it("reads commas and newlines inside quotes", () => {
    expect(parseCsvRows('nama,harga\n"Roti, bakar",15000\n"Kopi\nsusu",18000\n', ",")).toEqual([
      ["nama", "harga"],
      ["Roti, bakar", "15000"],
      ["Kopi\nsusu", "18000"],
    ]);
  });

  it("leaves an unreadable price empty and marks an ambiguous one for confirmation", () => {
    const result = parseMenuCsv("nama,harga\nGarlic Bread,25\nSpaghetti,tanya kasir\nLatte,28000\n");
    if (!result.ok) throw new Error(result.error);
    const [bread, spaghetti, latte] = result.value.dishes;
    expect(bread).toMatchObject({ price: 25, priceAlternatives: [25000] });
    expect(priceNeedsConfirmation(bread)).toBe(true);
    expect(spaghetti.price).toBeNull();
    expect(priceNeedsConfirmation(latte)).toBe(false);
  });

  it.each([
    ["Rp25.000", 25000],
    ["25,000", 25000],
    ["1.250.000", 1250000],
    ["25k", 25000],
    ["18000,00", 18000],
    ["25.5", null],
    ["-5000", null],
    ["", null],
  ])("price %j → %j", (cell, value) => {
    expect(parseCsvPrice(cell)).toBe(value);
  });

  it("explains a file without a name column or without rows", () => {
    expect(parseMenuCsv("produk_id,qty\n1,2\n")).toMatchObject({ ok: false, error: expect.stringMatching(/judul kolom/) });
    expect(parseMenuCsv("nama,harga\n")).toMatchObject({ ok: false, error: expect.stringMatching(/Tidak ada item/) });
    expect(parseMenuCsv("")).toMatchObject({ ok: false });
  });
});
