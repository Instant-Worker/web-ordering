/** CRM's calendar: birthdays, daily suggestions and dates in messages follow Jakarta's day. */
import { CRM_TIME_ZONE } from "@/lib/crm/reward-sentence";

export { CRM_TIME_ZONE };

/** The calendar date in CRM_TIME_ZONE as { year, month, day }. */
export function localDate(now: Date): { year: number; month: number; day: number } {
  const parts = new Intl.DateTimeFormat("en-CA", { year: "numeric", month: "2-digit", day: "2-digit", timeZone: CRM_TIME_ZONE }).formatToParts(now);
  const get = (type: string) => Number(parts.find((p) => p.type === type)?.value);
  return { year: get("year"), month: get("month"), day: get("day") };
}

/** Midnight in Jakarta (UTC+7, no daylight saving) on the first day of `now`'s month, `back` months earlier. */
export function monthStart(now: Date, back = 0): Date {
  const { year, month } = localDate(now);
  return new Date(Date.UTC(year, month - 1 - back, 1) - 7 * 3_600_000);
}
