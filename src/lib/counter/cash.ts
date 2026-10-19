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
