import { describe, expect, it } from "vitest";
import { keptByMethod, moneyBack } from "@/components/counter/VoidSheet";

const payment = (amount: number, kept?: number) => ({ id: `p${amount}`, method: "cash_at_counter", amount, tendered: null, change: null, referenceNo: null, status: "paid", kept });

describe("Counter void sheet money (review of #236)", () => {
  it("promises no refund on an order that still owes more than was paid", () => {
    // Rp20.000 paid of Rp60.000: voiding Rp10.000 leaves Rp50.000 owed, so nothing goes back.
    const part = { payments: [payment(20_000, 20_000)], refunds: [], grandTotal: 60_000, keptTotal: 20_000, owedTotal: 60_000 };
    expect(moneyBack(part, 10_000)).toBe(0);
    expect(moneyBack(part, 50_000)).toBe(10_000);
  });

  it("counts a bill's payment, and what other orders of the bill already took from it", () => {
    // An order of Rp30.000 on a Rp50.000 bill paid in full; a sibling's refund left Rp45.000 kept.
    const onBill = { payments: [payment(50_000, 45_000)], refunds: [], grandTotal: 30_000, keptTotal: 45_000, owedTotal: 45_000 };
    expect(keptByMethod(onBill)).toEqual([{ method: "cash_at_counter", kept: 45_000 }]);
    expect(moneyBack(onBill, 30_000)).toBe(30_000);
  });

  it("falls back to the order's own payments and refunds from an older server", () => {
    const old = { payments: [payment(40_000)], refunds: [{ id: "r", paymentId: "p40000", method: "cash_at_counter", amount: 5_000, status: "succeeded" as const, reason: "x" }], grandTotal: 35_000 };
    expect(moneyBack(old, 10_000)).toBe(10_000);
  });
});
