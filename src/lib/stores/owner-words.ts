/**
 * Channels and pay modes in the owner's words, as Studio's forms show them, for every message that
 * names them (PM, 19 Okt 2026): "QR meja", "QR di kasir", "QR bawa pulang"; never "dine_in" or
 * "takeaway". Pure, so the banner, Pembayaran and the store copy say the same thing.
 */

export const PAYMENT_TIMING_LABEL = {
  pay_per_order: "Bayar tiap pesan",
  pay_at_counter: "Bayar di kasir",
  open_bill: "Open bill",
} as const;

/** The QR guests order through on a channel: dine in from the table or the counter QR, or takeaway. */
export function ownerChannelName(channel: string, dineInMode: string | null): string {
  if (channel === "takeaway") return "QR bawa pulang";
  if (channel === "dine_in") return dineInMode === "counter" ? "QR di kasir" : "QR meja";
  return channel === "delivery" ? "Antar" : channel;
}

export function paymentTimingLabel(timing: string): string {
  return (PAYMENT_TIMING_LABEL as Record<string, string>)[timing] ?? timing;
}
