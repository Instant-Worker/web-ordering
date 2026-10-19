/**
 * A discount percent as Indonesian readers write it (#414): a decimal comma, up to the three decimals a
 * discount may have, so "33.333" reads "33,333" and never "33.333" (thirty-three thousand). Percents
 * never reach a thousand, so no grouping separator appears.
 */
export function formatPercent(value: string | number): string {
  return Number(value).toLocaleString("id-ID", { maximumFractionDigits: 3, useGrouping: false });
}
