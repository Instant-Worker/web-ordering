/**
 * Which pay mode and dine-in mode a channel may combine. Pure, so the save path (`checkChannel` in
 * `src/server/stores/config.ts`) and the Studio store preview share one rule and cannot drift.
 */

export const PAYMENT_TIMINGS = ["pay_per_order", "pay_at_counter", "open_bill"] as const;
export type PaymentTiming = (typeof PAYMENT_TIMINGS)[number];
export type DineInMode = "table_qr" | "counter";

export function isPaymentTiming(value: unknown): value is PaymentTiming {
  return typeof value === "string" && (PAYMENT_TIMINGS as readonly string[]).includes(value);
}

/** The first reason a channel's pay mode and dine-in mode cannot be saved together, or null. */
export function channelComboProblem(config: { channel: string; paymentTiming: string; dineInMode: string | null }): string | null {
  if (!isPaymentTiming(config.paymentTiming)) return "Cara bayar tidak dikenal.";
  if (config.paymentTiming === "open_bill" && config.channel !== "dine_in") return "Open bill hanya untuk makan di tempat.";
  if (config.channel === "dine_in" && config.dineInMode !== "table_qr" && config.dineInMode !== "counter") {
    return "Pilih cara tamu makan di tempat memesan.";
  }
  if (config.channel !== "dine_in" && config.dineInMode !== null) return "Mode meja hanya untuk makan di tempat.";
  if (config.paymentTiming === "open_bill" && config.dineInMode !== "table_qr") return "Open bill butuh QR meja, supaya pesanan tercatat per meja.";
  return null;
}
