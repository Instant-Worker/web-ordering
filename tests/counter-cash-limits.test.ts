import { describe, expect, it } from "vitest";
import { TENDERED_MAX_RUPIAH, openingCashAmount, tenderedProblem } from "@/lib/counter/cash";
import { tenderedRupiah } from "@/server/counter/input";

describe("Opening cash on Buka shift (#1390)", () => {
  it("is empty until a digit is typed, so a shift never opens on a blank field", () => {
    expect(openingCashAmount("")).toBeNull();
    expect(openingCashAmount("abc")).toBeNull();
  });

  it("reads typed digits and ignores everything else; Rp 0 is a typed choice", () => {
    expect(openingCashAmount("0")).toBe(0);
    expect(openingCashAmount("Rp 200.000")).toBe(200_000);
    expect(openingCashAmount("a1b2")).toBe(12);
    expect(openingCashAmount("9".repeat(20))).toBeLessThanOrEqual(100_000_000_000);
  });
});

describe("Uang diterima on a cash payment (#1394)", () => {
  it("takes up to the ceiling and refuses above it, in the till and on the server", () => {
    expect(tenderedProblem(TENDERED_MAX_RUPIAH)).toBeNull();
    expect(tenderedProblem(99_999_999_999)).toMatch(/paling banyak Rp100\.000\.000/);
    expect(tenderedRupiah(TENDERED_MAX_RUPIAH, "tendered")).toBe(TENDERED_MAX_RUPIAH);
    expect(() => tenderedRupiah(TENDERED_MAX_RUPIAH + 1, "tendered")).toThrow(/tendered/);
  });
});
