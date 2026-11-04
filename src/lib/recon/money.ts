/*
 * Rupiah from text, for gateway notifications and (from part b) uploaded reports. Rupiah has no sen, so the
 * result is a whole number or null: a fraction other than zeros, a doubled sign or currency, or a number a
 * float cannot hold exactly is refused, never rounded (R-REK-01). The text is read with a pattern and
 * `Number` only sees digits, so nothing here depends on float parsing of a decimal.
 */

export interface RupiahFormat {
  /** Thousands separator of the source, or null when it has none ("45000.00"). */
  thousands: "." | "," | null;
  decimal: "." | ",";
}

const escape = (c: string) => `\\${c}`;

export function parseRupiah(text: string, format: RupiahFormat): number | null {
  let s = text.trim();
  const negative = s.startsWith("-");
  if (negative) s = s.slice(1).trimStart();
  if (/^rp/i.test(s)) s = s.slice(2).trimStart();
  const int = format.thousands ? `\\d{1,3}(?:${escape(format.thousands)}\\d{3})+|\\d+` : "\\d+";
  const match = new RegExp(`^(${int})(?:${escape(format.decimal)}(\\d+))?$`).exec(s);
  if (!match || (match[2] && !/^0+$/.test(match[2]))) return null;
  const digits = format.thousands ? match[1].split(format.thousands).join("") : match[1];
  const value = Number(digits);
  if (!Number.isSafeInteger(value)) return null;
  return negative && value !== 0 ? -value : value;
}
