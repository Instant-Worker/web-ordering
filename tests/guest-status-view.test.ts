import { describe, expect, it } from "vitest";
import { guestStatusView } from "@/lib/ordering/status-view";

/*
 * Which screen the guest's status page shows, from the server's order alone (ADR-034). An order whose
 * payment time ran out before the guest's money arrived, and which was not revived (#366), must not
 * offer to pay again: its payment is paid and waits for a refund.
 */
describe("guest status view (#366)", () => {
  it("shows an expired order whose late payment was taken as waiting for a refund, not as a payment to try again", () => {
    expect(guestStatusView({ status: "expired", paymentStatus: "unpaid", payment: { status: "paid" } })).toBe("paid_after_expiry");
  });

  it("does not say the shop cancelled an order that its own payment ended, when the late payment waits for a refund", () => {
    expect(guestStatusView({ status: "cancelled", paymentStatus: "unpaid", payment: { status: "paid" }, cancellation: { by: "payment" } })).toBe("paid_after_payment_end");
    expect(guestStatusView({ status: "cancelled", paymentStatus: "unpaid", payment: { status: "paid" }, cancellation: { by: "store" } })).toBe("paid_after_cancel");
  });

  it("keeps the other screens as they were", () => {
    expect(guestStatusView({ status: "expired", paymentStatus: "unpaid", payment: { status: "expired" } })).toBe("ended");
    expect(guestStatusView({ status: "expired", paymentStatus: "unpaid", payment: null })).toBe("ended");
    expect(guestStatusView({ status: "cancelled", paymentStatus: "unpaid", payment: { status: "paid" } })).toBe("paid_after_cancel");
    expect(guestStatusView({ status: "placed", paymentStatus: "paid", payment: { status: "paid" } })).toBe("order");
    expect(guestStatusView({ status: "pending_payment", paymentStatus: "pending", payment: { status: "pending" } })).toBe("waiting");
  });
});
