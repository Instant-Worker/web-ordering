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

/**
 * The pay mode a channel runs with right now (ADR-034, #162). A channel set to "bayar tiap pesan" while
 * the merchant has no payment gateway on is paid at the counter instead: the order is saved, Counter
 * takes the money with the method really used, and the kitchen and POS follow the pay-at-counter rule.
 * Nothing is written: once the gateway is on, the same channel is paid online again.
 */
export function effectiveTiming(stored: PaymentTiming, gatewayOn: boolean): PaymentTiming {
  return stored === "pay_per_order" && !gatewayOn ? "pay_at_counter" : stored;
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
