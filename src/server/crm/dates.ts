/** Western Indonesian time is UTC+7 all year; Indonesia has no daylight saving. */
const WIB_OFFSET_MS = 7 * 3_600_000;

/**
 * `date` moved by whole months on the Jakarta calendar, keeping the time of day. When the target
 * month is shorter, the day is capped at its last day: 31 January plus one month is 28 February
 * (29 in a leap year), not 3 March as `Date.setMonth` gives. Negative `months` go back.
 */
export function addMonths(date: Date, months: number): Date {
  const local = new Date(date.getTime() + WIB_OFFSET_MS);
  const day = local.getUTCDate();
  const target = new Date(local.getTime());
  target.setUTCDate(1);
  target.setUTCMonth(target.getUTCMonth() + months);
  const lastDay = new Date(Date.UTC(target.getUTCFullYear(), target.getUTCMonth() + 1, 0)).getUTCDate();
  target.setUTCDate(Math.min(day, lastDay));
  return new Date(target.getTime() - WIB_OFFSET_MS);
}
