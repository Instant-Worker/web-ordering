/*
 * A Singapay money-in webhook, checked for shape after its signature is verified (signature.ts). Only
 * the QRIS event is read; the other money-in events that share the URL (virtual account, payment link,
 * e-wallet) are acknowledged and left alone until their adapters exist. Like Midtrans, the webhook only
 * says "look at this payment": the status check, not the body, is what may mark an order paid.
 */

export class SingapayNotificationError extends Error {}

export type SingapayNotification =
  | {
      kind: "qris_paid";
      /** Singapay's numeric transaction id, what the status check takes. */
      transactionId: string;
      reffNo: string;
      /** Our payment id, sent as `merchant_reff_no` when the QR was made. */
      merchantReffNo: string | null;
      totalAmountRupiah: number;
    }
  | { kind: "ignored"; event: string };

const obj = (value: unknown): Record<string, unknown> | null => (typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : null);
const str = (value: unknown, max = 200) => (typeof value === "string" && value.length > 0 && value.length <= max ? value : null);

export function parseSingapayNotification(body: unknown): SingapayNotification {
  const root = obj(body);
  const event = str(root?.event, 80);
  if (!root || !event) throw new SingapayNotificationError("webhook has no event");
  if (event !== "qris-acquirer-transaction") return { kind: "ignored", event };
  const transaction = obj(obj(root.data)?.transaction);
  const total = obj(transaction?.total_amount);
  const id = transaction?.id;
  const amount = total?.value;
  const reffNo = str(transaction?.reff_no);
  if (!transaction || !reffNo || typeof id !== "number" || !Number.isSafeInteger(id)) throw new SingapayNotificationError("QRIS webhook has no transaction id");
  // The docs say this webhook always sends "paid" while the status API says "success"; either means paid, anything else is not a payment to act on.
  if (transaction.status !== "paid" && transaction.status !== "success") throw new SingapayNotificationError("QRIS webhook status is not paid");
  if (typeof amount !== "number" || !Number.isSafeInteger(amount) || amount <= 0 || total?.currency !== "IDR") throw new SingapayNotificationError("QRIS webhook amount is not whole rupiah");
  return { kind: "qris_paid", transactionId: String(id), reffNo, merchantReffNo: str(transaction.merchant_reff_no, 255), totalAmountRupiah: amount };
}

/** Keys removed before a webhook is logged or kept: anything that could carry a key, token or the customer's account. */
const SECRET_KEY = /signature|authorization|password|token|secret|pan|email|phone/i;

/** A copy of the webhook that is safe to keep for audit. */
export function redactSingapayPayload(value: unknown, depth = 0): unknown {
  if (depth > 6) return "[nested]";
  if (Array.isArray(value)) return value.slice(0, 50).map((item) => redactSingapayPayload(item, depth + 1));
  if (typeof value === "object" && value !== null) {
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, SECRET_KEY.test(key) ? "[redacted]" : redactSingapayPayload(item, depth + 1)]));
  }
  return value;
}
