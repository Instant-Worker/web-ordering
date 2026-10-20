const thousands = new Intl.NumberFormat("id-ID");

/** The highest price, item or option, Studio takes. The field and the server use this one number (#422). */
export const PRICE_MAX_RUPIAH = 100_000_000;

/** What the limit message says, so the field and the server name the same amount. */
export const PRICE_TOO_HIGH = `Harga terlalu besar. Paling tinggi Rp${thousands.format(PRICE_MAX_RUPIAH)}.`;

/**
 * "25000" as staff type it, shown as "25.000"; anything but digits is dropped. Null when it is over
 * PRICE_MAX_RUPIAH: the field keeps what it had instead of cutting the number short.
 */
export function formatPriceInput(value: string): string | null {
  const digits = value.replace(/\D/g, "").replace(/^0+(?=\d)/, "");
  if (digits.length > 15 || Number(digits) > PRICE_MAX_RUPIAH) return null;
  return digits ? thousands.format(Number(digits)) : "";
}
