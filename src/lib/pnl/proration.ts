/**
 * Operating costs over a period (ADR-052). Money is integer rupiah; nothing goes through a float.
 *
 * A monthly cost M in a month of D days counts, for days 1..k of the month, round_half_up(M × k / D).
 * Days a..b get share(b) − share(a − 1). The parts telescope, so the days of a month always add up to
 * exactly M, and any split of a month into periods adds up to M too: 6.000.000 for 1–15 October
 * (31 days) is 2.903.226, and 16–31 October is the other 3.096.774. A one-off cost counts whole on
 * its date. Dates are calendar dates (`YYYY-MM-DD`), compared as strings.
 */

export const COST_CATEGORIES = ["rent", "salaries", "utilities", "marketing", "other"] as const;
export type CostCategory = (typeof COST_CATEGORIES)[number];

export const COST_CATEGORY_LABELS: Record<CostCategory, string> = {
  rent: "Sewa",
  salaries: "Gaji",
  utilities: "Listrik dan air",
  marketing: "Pemasaran",
  other: "Lainnya",
};

export type CostRecurrence = "monthly" | "once";

export interface CostForPeriod {
  amount: number;
  recurrence: CostRecurrence;
  startsOn: string;
  endsOn: string | null;
}

export function daysInMonth(year: number, month: number): number {
  return new Date(Date.UTC(year, month, 0)).getUTCDate();
}

// BigInt() instead of literals: the TypeScript target is below ES2020.
const TWO = BigInt(2);

/** What days 1..k of a month of `days` days carry of a monthly amount, rounded half up. */
function share(amount: bigint, k: number, days: number): bigint {
  const d = BigInt(days);
  return (TWO * amount * BigInt(k) + d) / (TWO * d);
}

/** The part of a monthly amount that days `first`..`last` (1-based, inclusive) of one month carry. */
export function monthShare(amount: number, year: number, month: number, first: number, last: number): number {
  const days = daysInMonth(year, month);
  if (!Number.isSafeInteger(amount) || amount < 0) throw new Error("amount must be integer rupiah");
  if (first < 1 || last > days || first > last) throw new Error(`days ${first}..${last} are not in ${year}-${month}`);
  const value = BigInt(amount);
  return Number(share(value, last, days) - share(value, first - 1, days));
}

const parse = (date: string) => {
  const [y, m, d] = date.split("-").map(Number);
  return { y, m, d };
};
const pad = (n: number) => String(n).padStart(2, "0");

/** How much of a cost falls in the period `from`..`to` (inclusive). */
export function costInPeriod(cost: CostForPeriod, from: string, to: string): number {
  if (cost.recurrence === "once") return cost.startsOn >= from && cost.startsOn <= to ? cost.amount : 0;
  const start = cost.startsOn > from ? cost.startsOn : from;
  const end = cost.endsOn !== null && cost.endsOn < to ? cost.endsOn : to;
  if (start > end) return 0;
  let total = 0;
  const s = parse(start);
  const e = parse(end);
  for (let y = s.y, m = s.m; y < e.y || (y === e.y && m <= e.m); m === 12 ? ((y += 1), (m = 1)) : (m += 1)) {
    const first = y === s.y && m === s.m ? s.d : 1;
    const last = y === e.y && m === e.m ? e.d : daysInMonth(y, m);
    total += monthShare(cost.amount, y, m, first, last);
  }
  return total;
}

/** The months a period touches, with how many of their days it covers, for the note under the table. */
export function periodMonths(from: string, to: string): { month: string; days: number; of: number }[] {
  const s = parse(from);
  const e = parse(to);
  const months: { month: string; days: number; of: number }[] = [];
  for (let y = s.y, m = s.m; y < e.y || (y === e.y && m <= e.m); m === 12 ? ((y += 1), (m = 1)) : (m += 1)) {
    const first = y === s.y && m === s.m ? s.d : 1;
    const of = daysInMonth(y, m);
    const last = y === e.y && m === e.m ? e.d : of;
    months.push({ month: `${y}-${pad(m)}`, days: last - first + 1, of });
  }
  return months;
}
