/*
 * A Singapay money-in webhook, checked for shape after its signature is verified (signature.ts). The QRIS,
 * virtual account and e-wallet events are read; the others that share the URL (payment link, ...) are
 * acknowledged and left alone. Like Midtrans, the webhook only
 * says "look at this payment": the status check, not the body, is what may mark an order paid.
 */

export class SingapayNotificationError extends Error {}

/** The money-in events Pay reads: QRIS, virtual account and e-wallet. Payment link and the rest are acknowledged and left alone. */
export type SingapayPaymentSource = "qris" | "va" | "ewallet";

export type SingapayNotification =
  | {
      kind: "paid";
      source: SingapayPaymentSource;
      /** Singapay's own id of the transaction (a number for QRIS and e-wallet, a long string for a VA payment). */
      transactionId: string;
      reffNo: string;
      /** Our provider_ref, sent as `merchant_reff_no` when the charge was made. A VA webhook carries it in `reff_no`. */
      merchantReffNo: string | null;
      totalAmountRupiah: number;
    }
  | { kind: "ignored"; event: string };

const obj = (value: unknown): Record<string, unknown> | null => (typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : null);
const str = (value: unknown, max = 200) => (typeof value === "string" && value.length > 0 && value.length <= max ? value : null);

const EVENTS: Record<string, SingapayPaymentSource> = { "qris-acquirer-transaction": "qris", "va-transaction": "va", "ewallet-native-transaction": "ewallet" };

export function parseSingapayNotification(body: unknown): SingapayNotification {
  const root = obj(body);
  const event = str(root?.event, 80);
  if (!root || !event) throw new SingapayNotificationError("webhook has no event");
  const source = Object.hasOwn(EVENTS, event) ? EVENTS[event] : undefined;
  if (!source) return { kind: "ignored", event };
  const transaction = obj(obj(root.data)?.transaction);
  if (!transaction) throw new SingapayNotificationError(`${source} webhook has no transaction`);
  const reffNo = str(transaction.reff_no);
  // QRIS and e-wallet send the gross amount as `total_amount` (the e-wallet `amount` is the net after fees); a VA sends `amount`.
  const money = obj(source === "va" ? transaction.amount : transaction.total_amount);
  const amount = money?.value;
  const id = source === "va" ? str(transaction.transaction_id) : typeof transaction.id === "number" && Number.isSafeInteger(transaction.id) ? String(transaction.id) : null;
  if (!reffNo || !id) throw new SingapayNotificationError(`${source} webhook has no transaction id`);
  // The docs say these webhooks always send "paid" while the status API says "success"; either means paid, anything else is not a payment to act on.
  if (transaction.status !== "paid" && transaction.status !== "success") throw new SingapayNotificationError(`${source} webhook status is not paid`);
  if (typeof amount !== "number" || !Number.isSafeInteger(amount) || amount <= 0 || money?.currency !== "IDR") throw new SingapayNotificationError(`${source} webhook amount is not whole rupiah`);
  const merchantReffNo = source === "va" ? reffNo : str(transaction.merchant_reff_no, 255);
  return { kind: "paid", source, transactionId: id, reffNo, merchantReffNo, totalAmountRupiah: amount };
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
