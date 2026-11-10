import { createHash, createHmac, timingSafeEqual } from "node:crypto";

/*
 * Singapay signatures (docs: Security and Signature Validation, Building the X-Signature Header).
 * - Token request (v1.1): X-Signature = HMAC-SHA512 hex of `{client_id}_{client_secret}_{YYYYMMDD}`
 *   keyed with the client secret, for the current server date.
 * - Webhook: X-Signature = HMAC-SHA512 hex of `POST:{endpoint}:{token}:{sha256(body)}:{timestamp}`,
 *   where the body is parsed, its keys sorted recursively and encoded again, the token is the random
 *   Bearer value Singapay put in Authorization, and the endpoint is our path plus query exactly as
 *   configured in the dashboard. The docs key it with the client secret; the dashboard also shows an
 *   "HMAC Validation Key", so both are accepted until a real delivery shows which one is used.
 */

/** A webhook older or newer than this is a replay (docs: validate X-Timestamp within 5 minutes). */
export const WEBHOOK_TOLERANCE_SECONDS = 300;

const hmac512 = (data: string, key: string) => createHmac("sha512", key).update(data, "utf8").digest("hex");

/** YYYYMMDD of an instant in a time zone (Singapay is in Jakarta; UTC is the fallback when the date differs). */
export function dateStamp(now: Date, timeZone: "Asia/Jakarta" | "UTC"): string {
  const parts = new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" }).format(now);
  return parts.replaceAll("-", "");
}

export function tokenSignature(clientId: string, clientSecret: string, stamp: string): string {
  return hmac512(`${clientId}_${clientSecret}_${stamp}`, clientSecret);
}

function sortKeys(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sortKeys);
  if (typeof value === "object" && value !== null) {
    return Object.fromEntries(
      Object.keys(value)
        .sort()
        .map((key) => [key, sortKeys((value as Record<string, unknown>)[key])]),
    );
  }
  return value;
}

export function webhookStringToSign(rawBody: string, endpoint: string, token: string, timestamp: string): string | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawBody);
  } catch {
    return null;
  }
  const hashed = createHash("sha256").update(JSON.stringify(sortKeys(parsed)), "utf8").digest("hex");
  return `POST:${endpoint}:${token}:${hashed}:${timestamp}`;
}

export interface WebhookCheck {
  rawBody: string;
  /** Path and query of the notification URL configured in the dashboard. */
  endpoint: string;
  signature: string | null;
  timestamp: string | null;
  authorization: string | null;
  /** Every key a signature may be made with; at least one. */
  keys: string[];
}

/** Whether the webhook is authentic and fresh. Constant-time on the digest; false for anything malformed. */
export function verifyWebhook(check: WebhookCheck, now: Date = new Date()): boolean {
  const { signature, timestamp, authorization } = check;
  if (!signature || !/^[0-9a-f]{128}$/i.test(signature) || !timestamp || !/^\d{9,13}$/.test(timestamp) || !authorization) return false;
  // The docs say seconds; a 13-digit value is milliseconds and is read as such rather than refusing every webhook.
  const seconds = timestamp.length >= 13 ? Number(timestamp) / 1000 : Number(timestamp);
  if (Math.abs(now.getTime() / 1000 - seconds) > WEBHOOK_TOLERANCE_SECONDS) return false;
  const token = authorization.replace(/^Bearer\s+/i, "");
  const toSign = webhookStringToSign(check.rawBody, check.endpoint, token, timestamp);
  if (!toSign) return false;
  const given = Buffer.from(signature.toLowerCase(), "hex");
  // Every key is tried, so the time taken does not say which one matched.
  return check.keys.filter(Boolean).reduce((ok, key) => {
    const expected = Buffer.from(hmac512(toSign, key), "hex");
    return (expected.length === given.length && timingSafeEqual(expected, given)) || ok;
  }, false);
}
