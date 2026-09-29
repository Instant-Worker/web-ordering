/*
 * A Midtrans HTTP notification, checked for shape before anything trusts it. Its signature is checked
 * with the merchant's server key (signature.ts), and its state is never applied as sent: the payment
 * service asks the status API and applies that answer (ADR-034).
 */

export interface MidtransNotification {
  orderId: string;
  statusCode: string;
  /** Exactly as sent, because the signature covers the string. */
  grossAmount: string;
  signatureKey: string;
  transactionStatus: string;
  transactionId: string | null;
  fraudStatus: string | null;
}

export class MidtransNotificationError extends Error {}

const LIMIT = 200;

function field(body: Record<string, unknown>, name: string, required: true): string;
function field(body: Record<string, unknown>, name: string, required: false): string | null;
function field(body: Record<string, unknown>, name: string, required: boolean): string | null {
  const value = body[name];
  if (value === undefined || value === null || value === "") {
    if (required) throw new MidtransNotificationError(`notification has no ${name}`);
    return null;
  }
  if (typeof value !== "string" || value.length > LIMIT) throw new MidtransNotificationError(`notification ${name} is not valid`);
  return value;
}

export function parseMidtransNotification(body: unknown): MidtransNotification {
  if (typeof body !== "object" || body === null || Array.isArray(body)) throw new MidtransNotificationError("notification is not a JSON object");
  const raw = body as Record<string, unknown>;
  return {
    orderId: field(raw, "order_id", true),
    statusCode: field(raw, "status_code", true),
    grossAmount: field(raw, "gross_amount", true),
    signatureKey: field(raw, "signature_key", true),
    transactionStatus: field(raw, "transaction_status", true),
    transactionId: field(raw, "transaction_id", false),
    fraudStatus: field(raw, "fraud_status", false),
  };
}

/** The payment a notification is about, for its rate limit; anything unusable shares one bucket. */
export function notificationOrderId(body: unknown): string {
  const orderId = typeof body === "object" && body !== null ? (body as Record<string, unknown>).order_id : undefined;
  return typeof orderId === "string" && orderId.length > 0 && orderId.length <= 64 ? orderId.toLowerCase() : "invalid";
}

/** Keys removed before a notification is stored: its signature, and anything that could carry a key or token. */
const SECRET_KEY = /signature|server_key|authorization|password|token|secret/i;

/** A copy of the notification that is safe to keep for audit (webhook_events.payload). */
export function redactMidtransPayload(value: unknown, depth = 0): unknown {
  if (depth > 6) return "[nested]";
  if (Array.isArray(value)) return value.slice(0, 50).map((item) => redactMidtransPayload(item, depth + 1));
  if (typeof value === "object" && value !== null) {
    const out: Record<string, unknown> = {};
    for (const [key, item] of Object.entries(value)) {
      out[key] = SECRET_KEY.test(key) ? "[redacted]" : redactMidtransPayload(item, depth + 1);
    }
    return out;
  }
  if (typeof value === "string" && value.length > 500) return `${value.slice(0, 500)}…`;
  return value;
}
