/*
 * Servana payment method codes (`payment_methods.code`) and their Midtrans Snap rails.
 *
 * Assumption (Midtrans public docs, Snap `enabled_payments` and the status API's `payment_type`): the
 * codes below. DANA and OVO have no Snap code we could confirm, so a merchant on Midtrans is not offered
 * them until one is confirmed with Midtrans; cards stay off until a merchant approves them (ADR-003), so
 * `card` has no Snap code here either.
 */

const SNAP_CODE: Record<string, string> = {
  qris: "other_qris",
  gopay: "gopay",
  shopeepay: "shopeepay",
  va_bca: "bca_va",
  va_bni: "bni_va",
  va_bri: "bri_va",
  va_mandiri: "echannel",
  va_permata: "permata_va",
  // No `card` → `credit_card`: cards are off in the catalog until a merchant approves them (ADR-003),
  // and a mapping here would link and offer them the moment that row is switched on. Add it on purpose.
};

/** The Snap `enabled_payments` code for a Servana method, or null when Midtrans cannot take it. */
export const snapPaymentCode = (methodCode: string): string | null => SNAP_CODE[methodCode] ?? null;

const VA_BANK: Record<string, string> = { bca: "va_bca", bni: "va_bni", bri: "va_bri", permata: "va_permata" };

/** The Servana method a Midtrans transaction was paid with, from the status API's fields. */
export function methodFromMidtrans(body: Record<string, unknown>): string | null {
  const type = typeof body.payment_type === "string" ? body.payment_type : null;
  if (type === "qris") return "qris";
  if (type === "gopay" || type === "shopeepay") return type;
  if (type === "echannel") return "va_mandiri";
  if (type === "credit_card") return "card";
  if (type === "bank_transfer") {
    if (typeof body.permata_va_number === "string") return "va_permata";
    const first = Array.isArray(body.va_numbers) ? (body.va_numbers[0] as Record<string, unknown> | undefined) : undefined;
    const bank = typeof first?.bank === "string" ? first.bank.toLowerCase() : null;
    return bank ? (VA_BANK[bank] ?? null) : null;
  }
  return null;
}
