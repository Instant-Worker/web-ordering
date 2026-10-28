/**
 * The WhatsApp struk's state machine (#402, owner's ordering on #592: one resolver, no scattered
 * checks). Two questions, each answered here once, for the relay (web and QR orders, and every order
 * event) and for the cashier's "Kirim struk ke WA" alike. The full table is ADR-071's amendment in
 * docs/DECISIONS.md; "the struk's state table" in tests/wa-receipts-flow.test.ts walks every row of it.
 *
 * 1. `orderReceiptGate`: may this order carry a struk at all, now?
 * 2. `receiptStep`: given the struk message this order already has for this number, what happens?
 */

/** A struk is proof of payment (decision B of #595). A partial refund leaves money paid, so it still counts. */
const PAID = new Set(["paid", "paid_by_partner", "partially_refunded"]);


/** Why an order gets no struk, for a reason the cashier is told as an error (no number is saved). */
export type ReceiptRefusal = "test_order" | "not_paid" | "refunded" | "cancelled" | "expired";
export type OrderReceiptGate = "due" | ReceiptRefusal | "whatsapp_off" | "table_bill";

export const REFUSAL_TEXT: Record<ReceiptRefusal, string> = {
  test_order: "Pesanan uji tidak mengirim struk.",
  not_paid: "Struk dikirim setelah pesanan lunas.",
  refunded: "Pesanan ini sudah direfund penuh, struk tidak dikirim.",
  cancelled: "Pesanan ini dibatalkan, struk tidak dikirim.",
  expired: "Pesanan ini kedaluwarsa, struk tidak dikirim.",
};

export function orderReceiptGate(
  order: { isTest: boolean; status: string; paymentStatus: string; tableSessionId: string | null },
  whatsApp: boolean,
): OrderReceiptGate {
  // A test order sends nothing (ADR-058).
  if (order.isTest) return "test_order";
  if (order.paymentStatus === "refunded" || order.status === "refunded") return "refunded";
  // An order that did not go ahead gets no struk, paid or not: a paid one waits for its refund, and an
  // unpaid one will never be paid, so "setelah pesanan lunas" would send the cashier looking for a
  // payment (QA W-5; Hermes on dc3c95e3). Closed is checked before paid.
  if (order.status === "cancelled") return "cancelled";
  if (order.status === "expired") return "expired";
  // Still waiting for its payment, whatever a payment row says.
  if (!PAID.has(order.paymentStatus) || order.status === "pending_payment") return "not_paid";
  if (!whatsApp) return "whatsapp_off";
  // A struk of one order of a table's bill would mislead about what was paid. The bill has its own,
  // sent by the relay once the bill is paid (`dueReceipts`, #598), never from a cashier's tap.
  if (order.tableSessionId) return "table_bill";
  return "due";
}

/**
 * - `queue`: no message yet; queue one.
 * - `keep`: leave it. For the relay, every existing message: an order event never sends a struk twice
 *   and never revives one by itself. For the cashier, a message queued, being sent, sent, delivered or
 *   read: the answer is `already_sent`.
 * - `requeue` (cashier): the sender gave up. The same row goes back to the queue, due now, with fresh
 *   attempts, so the link in it (and the receipt's token) stays the same (review 5600712399), but only
 *   when CRM would still send it (`requeueFailedMessage`, review 5601641416). When CRM would not (the
 *   guest erased since, the text or address gone), it is handled as `replace`, so CRM's own rules answer.
 * - `replace` (cashier): CRM held it back (suppressed, or any state this table does not name). The
 *   reason may be gone, so it is asked again: the old row moves aside under its own key, kept for the
 *   record, and a new one is tried. When CRM holds it back again, everything is rolled back.
 */
export type ReceiptStep = "queue" | "keep" | "requeue" | "replace";

/** A message in these states went out or is on its way. "Being sent" is a queued row the sender claimed. */
const ON_ITS_WAY = new Set(["queued", "sent", "delivered", "read"]);

export function receiptStep(message: { status: string } | undefined, by: "relay" | "cashier"): ReceiptStep {
  if (!message) return "queue";
  if (by === "relay" || ON_ITS_WAY.has(message.status)) return "keep";
  return message.status === "failed" ? "requeue" : "replace";
}

/** The one dedupe key of a struk: one per order and number. */
export const receiptDedupeKey = (orderId: string, phone: string) => `receipt:${orderId}:${phone}`;
