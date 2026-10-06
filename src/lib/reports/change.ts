/**
 * How a number moved from one period to the next, for Studio's performance card. A previous period
 * without sales has no percentage to compare against, so it is "new" rather than infinity.
 */
export type Change = { kind: "change"; percent: number } | { kind: "new" } | { kind: "none" };

/** Whole percent, rounded half away from zero so a rise and a fall of the same size read the same. */
export function percentChange(current: number, previous: number): Change {
  if (previous === 0) return current === 0 ? { kind: "none" } : { kind: "new" };
  const exact = ((current - previous) * 100) / previous;
  const percent = Math.sign(exact) * Math.round(Math.abs(exact));
  return { kind: "change", percent: percent === 0 ? 0 : percent };
}

/** "+12%", "−8%" (a minus sign, not a hyphen), "0%", "baru", "tidak berubah". */
export function formatChange(change: Change): string {
  if (change.kind === "new") return "baru";
  if (change.kind === "none") return "tidak berubah";
  if (change.percent > 0) return `+${change.percent}%`;
  if (change.percent < 0) return `−${Math.abs(change.percent)}%`;
  return "0%";
}
