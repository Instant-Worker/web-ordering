import { PRICE_MAX_RUPIAH } from "@/lib/menu/price-input";

/** The most cash the till takes in one payment: Rp100 juta, the same ceiling as a price. Above it a typo, not a payment (#1394). */
export const TENDERED_MAX_RUPIAH = PRICE_MAX_RUPIAH;

/** Why this "Uang diterima" cannot be taken, or null. The server refuses the same amounts. */
export function tenderedProblem(tendered: number): string | null {
  return tendered > TENDERED_MAX_RUPIAH ? `Uang diterima paling banyak Rp${TENDERED_MAX_RUPIAH.toLocaleString("id-ID")}. Periksa lagi angkanya.` : null;
}

/** The float typed (11 digits at most, so it never passes the server's Rp100 miliar ceiling) on "Buka shift" as rupiah, or null while nothing is typed, so Rp 0 is only ever chosen on purpose (#1390). */
export function openingCashAmount(text: string): number | null {
  const digits = text.replace(/\D/g, "");
  return digits ? Number(digits.slice(0, 11)) : null;
}

/** Cash a guest is likely to hand over for this amount: exact, then the round figures above it. */
export function quickCash(amount: number): number[] {
  const values = new Set<number>([amount]);
  for (const step of [5_000, 10_000, 20_000, 50_000, 100_000]) {
    const up = Math.ceil(amount / step) * step;
    if (up > amount) values.add(up);
  }
  return [...values].sort((a, b) => a - b).slice(0, 6);
}

/**
 * Whether a card payment's details are complete. A store that lists EDC machines needs one picked;
 * a store with none listed takes the card without a machine (ADR-055, review of #208).
 */
export function cardDetailsReady(card: { reference: string; last4: string; terminalPicked: boolean; terminalCount: number }): boolean {
  return card.reference.length >= 4 && (card.last4.length === 0 || card.last4.length === 4) && (card.terminalPicked || card.terminalCount === 0);
}

/**
 * The Studio range for one payment with a method, as the server checks it (`checkMethodRange`): the
 * maximum always, the minimum unless the payment clears the bill. The pay sheet uses it for cash, card
 * and QRIS alike, so the cashier sees the limit before the server refuses it (review of #194).
 */
export function methodRangeProblem(
  range: { minAmount?: number | null; maxAmount?: number | null } | undefined,
  amount: number,
  outstanding: number,
): { kind: "max" | "min"; limit: number } | null {
  if (range?.maxAmount != null && amount > range.maxAmount) return { kind: "max", limit: range.maxAmount };
  if (range?.minAmount != null && amount < range.minAmount && amount !== outstanding) return { kind: "min", limit: range.minAmount };
  return null;
}
