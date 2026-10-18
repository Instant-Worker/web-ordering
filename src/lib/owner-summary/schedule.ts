/**
 * When a merchant's daily summary goes out (ADR-054). A send time is local to the merchant's stores
 * and belongs to a business date: from 12:00 it is that evening, before 12:00 the morning after, so
 * "01.00" summarises the day that just ended. Without a chosen time the summary goes 30 minutes after
 * the last store closes that day (store_hours), or at 22:00 when no hours are set.
 */

/** Minutes after the business date's local midnight; may pass 24 hours. */
export type SendOffset = number;

export const DEFAULT_SEND_MINUTES = 22 * 60;
export const AFTER_CLOSE_MINUTES = 30;
/** A tick that missed the send time still sends within this window; later the day is skipped. */
export const CATCH_UP_MINUTES = 6 * 60;

const minutesOf = (time: string) => {
  const [h, m] = time.split(":").map(Number);
  return h * 60 + m;
};

/** The send time a staff member picks ("22:30"), as an offset. */
export function chosenOffset(sendTime: string): SendOffset {
  const minutes = minutesOf(sendTime);
  return minutes < 12 * 60 ? 24 * 60 + minutes : minutes;
}

/** The automatic send time from one weekday's opening hours of every store: after the last close. */
export function afterCloseOffset(hours: readonly { open: string; close: string }[]): SendOffset {
  if (!hours.length) return DEFAULT_SEND_MINUTES;
  // A close at or before the opening time is past midnight (store_hours, migration 0001).
  const latest = Math.max(...hours.map((h) => (minutesOf(h.close) <= minutesOf(h.open) ? 24 * 60 : 0) + minutesOf(h.close)));
  return latest + AFTER_CLOSE_MINUTES;
}

/** store_hours.day_of_week of a date: 1 = Monday, 7 = Sunday. */
export function isoWeekday(date: string): number {
  return ((new Date(`${date}T00:00:00Z`).getUTCDay() + 6) % 7) + 1;
}

export function addDays(date: string, days: number): string {
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

function zoneParts(at: Date, timeZone: string) {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23" })
      .formatToParts(at)
      .map((p) => [p.type, p.value]),
  );
  return { date: `${parts.year}-${parts.month}-${parts.day}`, utc: Date.UTC(+parts.year, +parts.month - 1, +parts.day, +parts.hour, +parts.minute, +parts.second) };
}

/** The moment a local date starts in a time zone. Indonesian zones have no daylight saving. */
export function localMidnight(date: string, timeZone: string): Date {
  const guess = Date.parse(`${date}T00:00:00Z`);
  const offset = zoneParts(new Date(guess), timeZone).utc - guess;
  return new Date(guess - offset);
}

export function sendInstant(date: string, timeZone: string, offset: SendOffset): Date {
  return new Date(localMidnight(date, timeZone).getTime() + offset * 60_000);
}

/**
 * The business date whose summary is due at `now`: its send instant has passed, by less than the
 * catch-up window. Null when none is.
 */
export function dueBusinessDate(now: Date, timeZone: string, offsetFor: (date: string) => SendOffset): string | null {
  const today = zoneParts(now, timeZone).date;
  for (const date of [today, addDays(today, -1), addDays(today, -2)]) {
    const at = sendInstant(date, timeZone, offsetFor(date)).getTime();
    if (at <= now.getTime() && now.getTime() < at + CATCH_UP_MINUTES * 60_000) return date;
  }
  return null;
}

/** The latest business date whose summary has gone out, or would have: what the Studio preview shows. */
export function latestBusinessDate(now: Date, timeZone: string, offsetFor: (date: string) => SendOffset): string {
  const today = zoneParts(now, timeZone).date;
  for (const date of [today, addDays(today, -1), addDays(today, -2)]) {
    if (sendInstant(date, timeZone, offsetFor(date)).getTime() <= now.getTime()) return date;
  }
  return addDays(today, -3);
}

/** "22.30", or "01.00 (dini hari)" for a time past midnight. */
export function offsetLabel(offset: SendOffset): string {
  const minutes = offset % (24 * 60);
  const text = `${String(Math.floor(minutes / 60)).padStart(2, "0")}.${String(minutes % 60).padStart(2, "0")}`;
  return offset >= 24 * 60 ? `${text} (dini hari)` : text;
}

/** WIB, WITA or WIT for the Indonesian zones; the zone name otherwise. */
export function zoneLabel(timeZone: string): string {
  return ({ "Asia/Jakarta": "WIB", "Asia/Pontianak": "WIB", "Asia/Makassar": "WITA", "Asia/Jayapura": "WIT" } as Record<string, string>)[timeZone] ?? timeZone;
}
