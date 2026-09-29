import { createHash, timingSafeEqual } from "node:crypto";

/*
 * Midtrans signs each HTTP notification with `signature_key` = SHA-512 hex of
 * order_id + status_code + gross_amount + server key (assumption from Midtrans's public docs on
 * notification verification). The inputs are the strings exactly as Midtrans sent them: "45000.00"
 * and "45000" give different signatures.
 */

export function midtransSignature(orderId: string, statusCode: string, grossAmount: string, serverKey: string): string {
  return createHash("sha512").update(`${orderId}${statusCode}${grossAmount}${serverKey}`, "utf8").digest("hex");
}

/** Whether a notification's signature was made with this server key. Constant-time on the digest. */
export function verifyMidtransSignature(
  fields: { orderId: string; statusCode: string; grossAmount: string; signatureKey: string },
  serverKey: string,
): boolean {
  if (!serverKey || !/^[0-9a-f]{128}$/i.test(fields.signatureKey)) return false;
  const expected = Buffer.from(midtransSignature(fields.orderId, fields.statusCode, fields.grossAmount, serverKey), "hex");
  const given = Buffer.from(fields.signatureKey.toLowerCase(), "hex");
  return expected.length === given.length && timingSafeEqual(expected, given);
}
