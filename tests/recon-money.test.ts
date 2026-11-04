import { describe, expect, it } from "vitest";
import { parseRupiah } from "@/lib/recon/money";

const midtrans = { thousands: null, decimal: "." } as const;
const idCsv = { thousands: ".", decimal: "," } as const;
const enCsv = { thousands: ",", decimal: "." } as const;

describe("parseRupiah (R-REK-01: whole rupiah, no float)", () => {
  it("reads Midtrans gross_amount as it arrives", () => {
    expect(parseRupiah("45000.00", midtrans)).toBe(45000);
    expect(parseRupiah("45000", midtrans)).toBe(45000);
    expect(parseRupiah(" 45000.0 ", midtrans)).toBe(45000);
  });

  it("reads Indonesian and English thousands styles", () => {
    expect(parseRupiah("1.234.567", idCsv)).toBe(1234567);
    expect(parseRupiah("Rp 1.234.567,00", idCsv)).toBe(1234567);
    expect(parseRupiah("Rp1,234,567.00", enCsv)).toBe(1234567);
  });

  it("refuses a fraction of a rupiah instead of rounding it", () => {
    expect(parseRupiah("1234567.50", midtrans)).toBeNull();
    expect(parseRupiah("1.000,50", idCsv)).toBeNull();
    expect(parseRupiah("12.5", midtrans)).toBeNull();
    expect(parseRupiah("45000.001", midtrans)).toBeNull();
  });

  it("reads a negative amount and refuses a doubled sign or currency", () => {
    expect(parseRupiah("-25000.00", midtrans)).toBe(-25000);
    expect(parseRupiah("--25000", midtrans)).toBeNull();
    expect(parseRupiah("Rp Rp 25.000", idCsv)).toBeNull();
  });

  it("refuses empty, text, misplaced separators and amounts a float would corrupt", () => {
    for (const bad of ["", "  ", "abc", "1.2.3", "1..000", ".5", "12 000", "1e5", "Infinity"]) expect(parseRupiah(bad, idCsv)).toBeNull();
    // 2^53 + 1 is not representable: a float would turn it into 9007199254740992.
    expect(parseRupiah("9007199254740993", midtrans)).toBeNull();
    expect(parseRupiah("9999999999", midtrans)).toBe(9999999999);
    expect(parseRupiah("0.1", midtrans)).toBeNull();
  });
});
