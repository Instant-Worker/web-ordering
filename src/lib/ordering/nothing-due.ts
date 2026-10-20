/*
 * The one rule for "this order has nothing to pay" (#534). The server answers it once per order and
 * sends the answer with the order (`nothingDue`): the guest's status page, checkout, Counter's board,
 * list and order sheet, and the kitchen release at placement all read it instead of comparing the
 * total themselves. Laporan and Ringkasan mirror it in SQL (`AWAITING_PAYMENT` in reports/sales.ts).
 */

/**
 * Payment statuses an Rp0 order can carry with nothing ever taken: still owed at the till or on a
 * table bill, or `paid` because closing its bill settled it with no payment (#556 N-2). An order
 * waiting for an online payment, paid by a partner or refunded is about money that moved, so never.
 */
const NOTHING_TAKEN = new Set(["pay_at_counter", "unpaid", "on_bill", "paid"]);

/** Whether an order owes nothing and never did: an Rp0 total no payment is or was taken for. */
export function nothingDue(order: { grandTotal: number; paymentStatus: string }): boolean {
  return order.grandTotal === 0 && NOTHING_TAKEN.has(order.paymentStatus);
}
