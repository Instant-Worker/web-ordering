/*
 * Which Servana payment method (`payment_methods.code`) is which method at Servana Pay (PAY-13, #1426). Pay names
 * methods after what the gateway can do: `qris`, `va_<bank>` and `ewallet_<wallet>`. Order's catalog keeps the
 * older codes (`dana`, `ovo`, `shopeepay`). Pure, so the guest page, order placement and Studio share one table.
 * GoPay has no Pay method: Singapay does not do it. Card is `card` on both sides (PAY-14).
 */

/** The virtual account banks Pay can make for Singapay, in the order a guest sees them. */
export const PAY_VA_BANKS = ["bca", "bni", "bri", "mandiri", "permata", "maybank", "cimb", "bsi", "muamalat", "bnc", "ocbc", "danamon"] as const;

export const PAY_BANK_NAMES: Record<(typeof PAY_VA_BANKS)[number], string> = {
  bca: "BCA",
  bni: "BNI",
  bri: "BRI",
  mandiri: "Mandiri",
  permata: "Permata",
  maybank: "Maybank",
  cimb: "CIMB Niaga",
  bsi: "BSI",
  muamalat: "Muamalat",
  bnc: "BNC",
  ocbc: "OCBC",
  danamon: "Danamon",
};

/** Order's wallet code to Pay's method code. */
const EWALLET_OF_ORDER: Record<string, string> = { ovo: "ewallet_ovo", shopeepay: "ewallet_shopeepay", dana: "ewallet_dana" };

/** The Pay method for an Order method code, or null when Pay cannot take it (cash, GoPay, EDC). */
export function payMethodOf(orderCode: string): string | null {
  if (orderCode === "qris" || orderCode === "card") return orderCode;
  if (orderCode.startsWith("va_")) return (PAY_VA_BANKS as readonly string[]).includes(orderCode.slice(3)) ? orderCode : null;
  return EWALLET_OF_ORDER[orderCode] ?? null;
}

/** The Order code behind a Pay method code (`ewallet_dana` is `dana`), or null for one Order does not know. */
export function orderCodeOfPayMethod(payMethod: string): string | null {
  if (payMethodOf(payMethod) === payMethod) return payMethod;
  return Object.entries(EWALLET_OF_ORDER).find(([, pay]) => pay === payMethod)?.[0] ?? null;
}
