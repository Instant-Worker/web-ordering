/**
 * Which pay mode and dine-in mode a channel may combine. Pure, so the save path (`checkChannel` in
 * `src/server/stores/config.ts`) and the Studio store preview share one rule and cannot drift.
 */

export const PAYMENT_TIMINGS = ["pay_per_order", "pay_at_counter", "open_bill"] as const;
export type PaymentTiming = (typeof PAYMENT_TIMINGS)[number];
export type DineInMode = "table_qr" | "counter";

/**
 * A stored `dine_in_mode` as every reader takes it: NULL (an older or hand-written row) and anything
 * unknown are table QR, only "counter" is the counter QR. One rule for Studio, the guest page and the
 * store list, so they cannot disagree (reviews 5567058994 of #360 and of #392).
 */
export function dineInModeOf(stored: string | null | undefined): DineInMode {
  return stored === "counter" ? "counter" : "table_qr";
}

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

/**
 * The pay mode guests get on a channel, or null when they cannot order on it at all. Any channel that
 * ends up paid at the till (set to "bayar di kasir" or open bill, or "bayar tiap pesan" falling back with
 * no gateway) needs a till that can take the money (Tunai or an EDC card). Without it the order could be
 * placed and sent to the kitchen and then never settled, so it is refused instead (reviews 5566073407
 * and 5566249844 of #201; PM 19 Okt 2026). Nothing is switched on for the merchant.
 */
export function guestTiming(stored: PaymentTiming, gatewayOn: boolean, tillTakesMoney: boolean): PaymentTiming | null {
  const timing = effectiveTiming(stored, gatewayOn);
  return timing !== "pay_per_order" && !tillTakesMoney ? null : timing;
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
