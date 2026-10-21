import { describe, expect, it } from "vitest";
import { canReprintKitchen } from "@/lib/counter/kitchen-reprint";

/*
 * #523 (QA of #502, R-ORD-5-04): a guest order paid per order at the counter reaches the kitchen only once
 * it is paid (#442). Its order sheet offered "Cetak ulang dapur" before that, and the ticket printed. The
 * sheet shows the button only when the kitchen may have the order; the server refuses it too.
 */
describe("Cetak ulang dapur on the order sheet (#523)", () => {
  it("is not offered while the order waits for its payment", () => {
    expect(canReprintKitchen({ kitchenAwaitsPayment: true })).toBe(false);
  });

  it("is offered once the order is paid, and for every order that never waited", () => {
    expect(canReprintKitchen({ kitchenAwaitsPayment: false })).toBe(true);
    // An older server sends no flag: the button stays, and the server decides.
    expect(canReprintKitchen({})).toBe(true);
  });

  it("is not offered on a cancelled or expired order, which the server refuses first (#534)", () => {
    for (const status of ["cancelled", "expired"]) {
      expect(canReprintKitchen({ status, kitchenAwaitsPayment: false })).toBe(false);
      expect(canReprintKitchen({ status, kitchenAwaitsPayment: true })).toBe(false);
    }
    expect(canReprintKitchen({ status: "completed", kitchenAwaitsPayment: false })).toBe(true);
  });
});
