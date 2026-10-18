const thousands = new Intl.NumberFormat("id-ID");

/** The most digits a typed price may have: Rp999.999.999, under the server's PRICE_MAX_RUPIAH. */
export const PRICE_INPUT_DIGITS = 9;

/**
 * "25000" as staff type it, shown as "25.000"; anything but digits is dropped. Null when it has more
 * digits than a price may: the field keeps what it had instead of cutting the number short.
 */
export function formatPriceInput(value: string): string | null {
  const digits = value.replace(/\D/g, "").replace(/^0+(?=\d)/, "");
  if (digits.length > PRICE_INPUT_DIGITS) return null;
  return digits ? thousands.format(Number(digits)) : "";
}
