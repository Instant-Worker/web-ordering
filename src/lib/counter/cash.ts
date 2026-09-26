/** Cash a guest is likely to hand over for this amount: exact, then the round figures above it. */
export function quickCash(amount: number): number[] {
  const values = new Set<number>([amount]);
  for (const step of [5_000, 10_000, 20_000, 50_000, 100_000]) {
    const up = Math.ceil(amount / step) * step;
    if (up > amount) values.add(up);
  }
  return [...values].sort((a, b) => a - b).slice(0, 6);
}
