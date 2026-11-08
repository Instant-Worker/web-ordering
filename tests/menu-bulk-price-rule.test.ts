import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

const { applyPriceRule, previewPriceRule } = await import("@/server/menu/bulk/price-rule");
const { detectDelimiter, parseCsvRows } = await import("@/server/menu/csv-draft");

const base = { kind: "base" } as const;
const up = (value: number, round?: Parameters<typeof applyPriceRule>[0]["round"]) => ({ mode: "percent_up" as const, value, round, target: base });
const down = (value: number, round?: Parameters<typeof applyPriceRule>[0]["round"]) => ({ mode: "percent_down" as const, value, round, target: base });

describe("price rule in whole rupiah", () => {
  it("raises and lowers by basis points, half rounding up, without fractions", () => {
    expect(applyPriceRule(up(1000), 25000)).toBe(27500);
    expect(applyPriceRule(up(1050), 25000)).toBe(27625);
    expect(applyPriceRule(up(1), 9999)).toBe(10000); // 0,01% of 9.999 is 1 after half-up
    expect(applyPriceRule(up(3333), 10001)).toBe(13334);
    expect(applyPriceRule(down(1000), 25000)).toBe(22500);
    expect(applyPriceRule(down(5), 10000)).toBe(9995);
    expect(Number.isInteger(applyPriceRule(up(1234), 7777))).toBe(true);
  });

  it("sets a price and rounds to 100, 500 or 1.000 nearest, up or down", () => {
    expect(applyPriceRule({ mode: "set", value: 18000, target: base }, 1)).toBe(18000);
    expect(applyPriceRule(up(1000, { to: 1000, direction: "nearest" }), 24300)).toBe(27000); // 26.730
    expect(applyPriceRule(up(1000, { to: 1000, direction: "nearest" }), 24800)).toBe(27000); // 27.280
    expect(applyPriceRule(up(0, { to: 500, direction: "nearest" }), 12250)).toBe(12500); // exactly half goes up
    expect(applyPriceRule(up(0, { to: 500, direction: "nearest" }), 12249)).toBe(12000);
    expect(applyPriceRule(up(0, { to: 100, direction: "up" }), 12201)).toBe(12300);
    expect(applyPriceRule(up(0, { to: 100, direction: "down" }), 12299)).toBe(12200);
    expect(applyPriceRule(up(0, { to: 1000, direction: "up" }), 12000)).toBe(12000);
  });

  it("stays between Rp0 and the price limit", () => {
    expect(applyPriceRule(down(100000), 5000)).toBe(0);
    expect(applyPriceRule(up(900000), 90_000_000)).toBe(100_000_000);
  });

  it("refuses fractions, negatives and other roundings instead of guessing", () => {
    expect(() => applyPriceRule(up(10.5), 1000)).toThrow("angka bulat");
    expect(() => applyPriceRule(up(-1), 1000)).toThrow("angka bulat");
    expect(() => applyPriceRule({ mode: "set", value: 100_000_001, target: base }, 1)).toThrow("terlalu besar");
    expect(() => applyPriceRule(up(100, { to: 250 as 500, direction: "up" }), 1000)).toThrow("100, 500 atau 1.000");
  });

  it("shows a few example results", () => {
    expect(previewPriceRule(up(1000), [10000, 20000, 30000, 40000])).toEqual([
      { before: 10000, after: 11000 },
      { before: 20000, after: 22000 },
      { before: 30000, after: 33000 },
    ]);
  });
});

describe("the separator of pasted text", () => {
  it("lets a tab win, also when a title holds a comma, and reads a single column", () => {
    expect(detectDelimiter("Nama\tHarga")).toBe("\t");
    expect(detectDelimiter("Nama, resmi\tHarga, Rp\tKategori")).toBe("\t");
    expect(detectDelimiter("Nama;Harga")).toBe(";");
    expect(detectDelimiter("Nama,Harga,Kategori")).toBe(",");
    expect(parseCsvRows("Nama\nEs Teh\nKopi", detectDelimiter("Nama"))).toEqual([["Nama"], ["Es Teh"], ["Kopi"]]);
  });

  it("keeps quoted cells with a comma or a line break together", () => {
    expect(parseCsvRows('Nama\tHarga\n"Es Teh, besar"\t8000\n"a\nb"\t9000', "\t")).toEqual([
      ["Nama", "Harga"],
      ["Es Teh, besar", "8000"],
      ["a\nb", "9000"],
    ]);
  });
});
