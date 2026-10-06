/**
 * Opening hours as week intervals. Pure, so the overnight and overlap rules are tested without a
 * database. Days are 1 (Monday) to 7 (Sunday); a close time earlier than the open time runs past
 * midnight into the next day.
 */

export interface HoursRange {
  day: number;
  open: string;
  close: string;
}

const WEEK = 7 * 24 * 60;
export const RANGES_PER_DAY_MAX = 4;

export const DAY_NAMES = ["Senin", "Selasa", "Rabu", "Kamis", "Jumat", "Sabtu", "Minggu"] as const;

export function minutes(time: string): number {
  const [h, m] = time.split(":").map(Number);
  return h * 60 + m;
}

/** A range as [start, end) minutes from Monday 00:00; end may pass the end of the week. */
function interval(range: HoursRange): [number, number] {
  const start = (range.day - 1) * 1440 + minutes(range.open);
  let length = minutes(range.close) - minutes(range.open);
  if (length <= 0) length += 1440;
  return [start, start + length];
}

const TIME = /^([01]\d|2[0-3]):([0-5]\d)$/;

/** The first problem with a set of ranges, or null. */
export function hoursProblem(ranges: readonly HoursRange[]): string | null {
  for (const range of ranges) {
    if (!Number.isInteger(range.day) || range.day < 1 || range.day > 7) return "Hari tidak dikenal.";
    if (!TIME.test(range.open) || !TIME.test(range.close)) return `${DAY_NAMES[range.day - 1]}: jam harus JJ:MM.`;
    if (range.open === range.close) return `${DAY_NAMES[range.day - 1]}: jam buka dan tutup tidak boleh sama.`;
  }
  for (let day = 1; day <= 7; day++) {
    if (ranges.filter((range) => range.day === day).length > RANGES_PER_DAY_MAX) {
      return `${DAY_NAMES[day - 1]}: paling banyak ${RANGES_PER_DAY_MAX} rentang jam.`;
    }
  }
  // Compare every pair on the week circle, shifting by a week so Sunday night meets Monday morning.
  const intervals = ranges.map((range) => ({ range, span: interval(range) }));
  for (let i = 0; i < intervals.length; i++) {
    for (let j = i + 1; j < intervals.length; j++) {
      const [a0, a1] = intervals[i].span;
      for (const shift of [-WEEK, 0, WEEK]) {
        const b0 = intervals[j].span[0] + shift;
        const b1 = intervals[j].span[1] + shift;
        if (a0 < b1 && b0 < a1) {
          const a = intervals[i].range;
          const b = intervals[j].range;
          return `Jam ${DAY_NAMES[a.day - 1]} ${a.open}–${a.close} bertabrakan dengan ${DAY_NAMES[b.day - 1]} ${b.open}–${b.close}.`;
        }
      }
    }
  }
  return null;
}

/** Local day of week (1 = Monday), date (YYYY-MM-DD) and minutes since midnight in a time zone. */
export function localClock(now: Date, timeZone: string): { day: number; date: string; minute: number } {
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone,
    weekday: "short",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).formatToParts(now);
  const get = (type: string) => parts.find((part) => part.type === type)?.value ?? "";
  const day = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"].indexOf(get("weekday")) + 1;
  return { day, date: `${get("year")}-${get("month")}-${get("day")}`, minute: Number(get("hour")) * 60 + Number(get("minute")) };
}

export function isValidTimeZone(timeZone: string): boolean {
  try {
    new Intl.DateTimeFormat("en-GB", { timeZone });
    return true;
  } catch {
    return false;
  }
}

export interface OpenState {
  open: boolean;
  /** Why the store is closed, for guests. */
  reason?: "closed_day" | "outside_hours" | "paused";
}

/**
 * Whether a store takes orders now. No hours at all means always open (the store has not set them).
 * A closure date closes the whole local day, including a range that started the evening before.
 */
export function openState(
  ranges: readonly HoursRange[],
  closedDates: ReadonlySet<string>,
  timeZone: string,
  now: Date,
  lastOrderBeforeCloseMin = 0,
): OpenState {
  const clock = localClock(now, timeZone);
  if (closedDates.has(clock.date)) return { open: false, reason: "closed_day" };
  if (ranges.length === 0) return { open: true };
  return rangesContain(ranges, clock, lastOrderBeforeCloseMin) ? { open: true } : { open: false, reason: "outside_hours" };
}

/** Whether a local weekday and minute falls inside any range, ending `endEarlyMin` before each close. */
export function rangesContain(ranges: readonly HoursRange[], clock: { day: number; minute: number }, endEarlyMin = 0): boolean {
  const at = (clock.day - 1) * 1440 + clock.minute;
  for (const range of ranges) {
    const [start, end] = interval(range);
    for (const shift of [0, -WEEK]) {
      if (at >= start + shift && at < end + shift - endEarlyMin) return true;
    }
  }
  return false;
}

/** Minutes a time zone is ahead of UTC at an instant. */
function zoneOffsetMinutes(timeZone: string, at: Date): number {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).formatToParts(at);
  const get = (type: string) => Number(parts.find((part) => part.type === type)?.value);
  const local = Date.UTC(get("year"), get("month") - 1, get("day"), get("hour"), get("minute"));
  return Math.round((local - Math.floor(at.getTime() / 60_000) * 60_000) / 60_000);
}

/**
 * The instant of a local date (YYYY-MM-DD) and minute since midnight in a time zone. Indonesian zones
 * have no daylight saving; the second pass corrects zones that do.
 */
export function zonedInstant(date: string, minute: number, timeZone: string): Date {
  const [y, m, d] = date.split("-").map(Number);
  const naive = Date.UTC(y, m - 1, d, 0, minute);
  let at = naive - zoneOffsetMinutes(timeZone, new Date(naive)) * 60_000;
  at = naive - zoneOffsetMinutes(timeZone, new Date(at)) * 60_000;
  return new Date(at);
}

/** A local date (YYYY-MM-DD) moved by whole days. */
export function addDays(date: string, days: number): string {
  const [y, m, d] = date.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d + days)).toISOString().slice(0, 10);
}

/** The weekday of a local date, 1 (Monday) to 7 (Sunday), as in `store_hours`. */
export function weekdayOf(date: string): number {
  const [y, m, d] = date.split("-").map(Number);
  return ((new Date(Date.UTC(y, m - 1, d)).getUTCDay() + 6) % 7) + 1;
}
