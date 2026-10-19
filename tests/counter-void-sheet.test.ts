import { describe, expect, it } from "vitest";
import { rupiah as rupiahText } from "@/components/counter/format";
import { cancelRefundNotice, keptByMethod, moneyBack, releasedBy, voidDecision } from "@/components/counter/VoidSheet";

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

  it("counts a voided line's share of tax and service in what it releases", () => {
    // Rp110.000: a Rp100.000 line and Rp10.000 PB1 on top; Rp10.000 was paid. Voiding the line releases
    // Rp110.000, so the Rp10.000 goes back, as the server does.
    const order = { subtotal: 100_000, charges: [{ type: "tax", name: "PB1", amount: 10_000, isInclusive: false }], payments: [payment(10_000, 10_000)], refunds: [], grandTotal: 110_000, keptTotal: 10_000, owedTotal: 110_000 };
    expect(releasedBy(order, 100_000)).toBe(110_000);
    expect(moneyBack(order, releasedBy(order, 100_000))).toBe(10_000);
    // A tax already inside the prices adds nothing.
    expect(releasedBy({ subtotal: 100_000, charges: [{ type: "tax", name: "PB1", amount: 9_091, isInclusive: true }] }, 50_000)).toBe(50_000);
  });

  it("decides a refund on an order on a bill from the bill's total and the order's own lines and charges (review of #298)", () => {
    // A Rp44.000 order (Rp40.000 and 10% PB1 on top) on a Rp66.000 bill paid in full. Voiding its
    // Rp20.000 line releases Rp22.000 of the bill; the payment keeps Rp66.000, so Rp22.000 goes back.
    const onBill = {
      subtotal: 40_000,
      charges: [{ type: "tax", name: "PB1", amount: 4_000, isInclusive: false }],
      payments: [payment(66_000, 66_000)],
      refunds: [],
      grandTotal: 44_000,
      keptTotal: 66_000,
      owedTotal: 66_000,
    };
    expect(voidDecision(onBill, 20_000, 1)).toEqual({ back: 22_000, label: "Batalkan dan kembalikan uang" });
    // The same bill not yet paid: nothing goes back, and the button says only what is voided.
    expect(voidDecision({ ...onBill, payments: [], keptTotal: 0 }, 20_000, 2)).toEqual({ back: 0, label: "Batalkan 2 item" });
  });

  it("tells the cashier to give back only what this cancel refunded, not an earlier void's refund too (#426)", () => {
    // QA round 2: 3× Rp20.000 paid in cash; one voided (Rp20.000 back), then the order cancelled.
    const result = {
      refunds: [
        { amount: 20_000, status: "succeeded" },
        { amount: 40_000, status: "succeeded" },
      ],
      refundsGiven: [{ amount: 40_000, status: "succeeded" }],
    };
    expect(cancelRefundNotice(result)).toBe(` Kembalikan ${rupiahText(40_000)} tunai ke tamu.`);
    // An answer without the field names no amount rather than the order's total.
    expect(cancelRefundNotice({})).toBe("");
  });
});
