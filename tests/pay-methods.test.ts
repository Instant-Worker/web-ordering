import { describe, expect, it } from "vitest";
import { orderCodeOfPayMethod, PAY_BANK_NAMES, PAY_VA_BANKS, payMethodOf } from "@/lib/payments/pay-methods";

describe("Order method codes at Servana Pay", () => {
  it("keeps qris and each virtual account bank, and renames the wallets", () => {
    expect(payMethodOf("qris")).toBe("qris");
    expect(payMethodOf("va_bca")).toBe("va_bca");
    expect(payMethodOf("dana")).toBe("ewallet_dana");
    expect(payMethodOf("ovo")).toBe("ewallet_ovo");
    expect(payMethodOf("shopeepay")).toBe("ewallet_shopeepay");
  });

  it("has no Pay method for GoPay, cash, EDC cards or a bank Singapay does not do", () => {
    for (const code of ["gopay", "cash_at_counter", "edc_debit", "card", "va_bogus", "va_", "ewallet_dana"]) expect(payMethodOf(code)).toBeNull();
  });

  it("maps back, and names every bank", () => {
    expect(orderCodeOfPayMethod("ewallet_dana")).toBe("dana");
    expect(orderCodeOfPayMethod("va_bni")).toBe("va_bni");
    expect(orderCodeOfPayMethod("ewallet_gopay")).toBeNull();
    for (const bank of PAY_VA_BANKS) {
      expect(PAY_BANK_NAMES[bank]).toBeTruthy();
      expect(orderCodeOfPayMethod(`va_${bank}`)).toBe(`va_${bank}`);
    }
  });
});
