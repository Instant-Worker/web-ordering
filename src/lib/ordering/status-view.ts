/**
 * Which screen the guest's order status page shows (ADR-034), read only from the server's order:
 * - `waiting`: the order waits for its online payment, which the page keeps checking;
 * - `paid_after_cancel`: the guest's payment settled after the shop cancelled the order, and it
 *   waits for a refund;
 * - `paid_after_payment_end`: the guest's payment settled after the order was ended by its own
 *   payment (`cancellation.by === "payment"`), not by the shop, and it waits for a refund (#366);
 * - `paid_after_expiry`: the guest's payment settled after the payment time ran out, and the order
 *   could not be revived (the store closed, or an item is gone or costs more now, #366), so the
 *   payment waits for a refund and the guest is never asked to pay again;
 * - `ended`: the payment ended without money, so nothing reached the kitchen;
 * - `cancelled`: the store cancelled the order (the cashier, with a reason) before it was paid (#164);
 * - `order`: anything else, shown as the order the kitchen or the counter has, including an order
 *   the counter took over after its payment time (`pay_at_counter`: pay at the cashier).
 */
export type GuestStatusView = "waiting" | "paid_after_cancel" | "paid_after_payment_end" | "paid_after_expiry" | "ended" | "cancelled" | "order";

/** What the decision reads: the order as the server returns it (JSON on the page, rows on the server). */
export interface GuestStatusInput {
  status: string;
  paymentStatus: string;
  payment: { status: string } | null;
  cancellation?: { by: "store" | "payment" } | null;
}

export function guestStatusView(order: GuestStatusInput): GuestStatusView {
  if (order.status === "pending_payment") return order.paymentStatus === "pay_at_counter" ? "order" : "waiting";
  if (order.status === "cancelled" && order.paymentStatus !== "paid" && order.payment?.status === "paid") {
    // The shop did not cancel an order its own payment ended; the page must not say it did.
    return order.cancellation?.by === "payment" ? "paid_after_payment_end" : "paid_after_cancel";
  }
  if (order.status === "expired" && order.paymentStatus !== "paid" && order.payment?.status === "paid") return "paid_after_expiry";
  if (order.status === "cancelled" && order.cancellation?.by === "store") return "cancelled";
  if (order.status === "expired" || (order.status === "cancelled" && order.paymentStatus === "unpaid")) return "ended";
  return "order";
}
