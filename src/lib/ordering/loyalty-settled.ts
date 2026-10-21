import { nothingDue } from "./nothing-due";

/*
 * When an order's held vouchers and points become final (QA C1 on #607). Only money taken in full
 * settles them, as ESB is sent an order only once it is fully paid (CLAUDE.md). `pay_at_counter` and
 * `on_bill` say where the guest will pay, not that anyone has: an order waiting at the till keeps its
 * voucher held until Counter takes the money (`settle`), and gives it back when it is cancelled, expires
 * or is left open past its hold (ADR-077). An order with nothing to pay (#534) is paid in full as it is.
 */

/** Payment statuses in which the order's money was taken. A refund later is undone on its own path. */
export const PAID_PAYMENT: ReadonlySet<string> = new Set(["paid", "paid_by_partner", "partially_refunded", "refunded"]);

/** Whether the order's held vouchers and points are final now. */
export function loyaltySettled(order: { paymentStatus: string; grandTotal: number }): boolean {
  return PAID_PAYMENT.has(order.paymentStatus) || nothingDue(order);
}
