import { describe, expect, it } from "vitest";
import { nothingDue } from "@/lib/ordering/nothing-due";

describe("an order with nothing to pay (#534)", () => {
  it("is an Rp0 order still owed at the till, on a bill, or settled by closing its bill", () => {
    for (const paymentStatus of ["pay_at_counter", "unpaid", "on_bill", "paid"]) {
      expect(nothingDue({ grandTotal: 0, paymentStatus })).toBe(true);
    }
  });

  it("is never an order with a total, whatever its payment status", () => {
    for (const paymentStatus of ["pay_at_counter", "unpaid", "on_bill", "paid"]) {
      expect(nothingDue({ grandTotal: 1, paymentStatus })).toBe(false);
    }
  });

  it("is never an order waiting for, paid by or refunded through someone else", () => {
    for (const paymentStatus of ["pending", "paid_by_partner", "refunded", "partially_refunded"]) {
      expect(nothingDue({ grandTotal: 0, paymentStatus })).toBe(false);
    }
  });
});
