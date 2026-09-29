import { PaymentProviderError, assertRupiah } from "@/lib/integrations/payment-provider";

/*
 * Rupiah at the Midtrans boundary. Servana keeps money as integer rupiah everywhere else.
 *
 * Assumption (Midtrans public docs): IDR has no minor unit at Midtrans, so a request's `gross_amount`
 * and item `price` are whole numbers, while notifications and the status API return `gross_amount` as
 * a decimal string such as "45000.00". The string is parsed without a float, and a non-zero fraction is
 * refused rather than rounded.
 */

/** The `gross_amount` sent to Midtrans for an integer rupiah amount. */
export function toMidtransGrossAmount(rupiah: number): number {
  assertRupiah(rupiah, "gross_amount");
  return rupiah;
}

/** An item `price` for Midtrans: whole rupiah, and may be negative (a rounding line). */
export function toMidtransItemPrice(rupiah: number): number {
  if (!Number.isSafeInteger(rupiah)) throw new PaymentProviderError("item price must be integer rupiah", false);
  return rupiah;
}

const AMOUNT = /^(\d{1,15})(?:\.(\d{1,2}))?$/;

/**
 * Integer rupiah from a `gross_amount` Midtrans sent ("45000.00", "45000" or 45000). Null when it is
 * missing, malformed or has a fraction of a rupiah, which a verified IDR payment never has.
 */
export function parseMidtransGrossAmount(value: unknown): number | null {
  const text = typeof value === "number" ? (Number.isSafeInteger(value) ? String(value) : "") : typeof value === "string" ? value.trim() : "";
  const match = AMOUNT.exec(text);
  if (!match) return null;
  if (match[2] && !/^0+$/.test(match[2])) return null;
  const rupiah = Number(match[1]);
  return Number.isSafeInteger(rupiah) ? rupiah : null;
}
