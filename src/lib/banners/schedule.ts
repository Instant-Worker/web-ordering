/**
 * When a promo banner runs (ADR-039). Start and end are wall-clock minutes in a store's own time zone,
 * written `YYYY-MM-DDTHH:MM` like an `<input type="datetime-local">`; strings in that form sort in time
 * order, so the rule is plain string comparison. Pure, so Studio and the tests share it.
 */

export type BannerPhase = "scheduled" | "active" | "ended";

export interface BannerSchedule {
  startsAt: string;
  /** Null runs until the banner is turned off. */
  endsAt: string | null;
}

const LOCAL_MINUTE = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})$/;

/** The minute `now` reads on a wall clock in `timeZone`, as `YYYY-MM-DDTHH:MM`. */
export function localMinute(now: Date, timeZone: string): string {
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).formatToParts(now);
  const get = (type: string) => parts.find((part) => part.type === type)?.value ?? "";
  return `${get("year")}-${get("month")}-${get("day")}T${get("hour")}:${get("minute")}`;
}

/** Start counts as running; the end minute does not, so a banner ending 17:00 is gone at 17:00. */
export function bannerPhase(schedule: BannerSchedule, nowLocal: string): BannerPhase {
  if (nowLocal < schedule.startsAt) return "scheduled";
  if (schedule.endsAt !== null && nowLocal >= schedule.endsAt) return "ended";
  return "active";
}

/** A real calendar minute in `YYYY-MM-DDTHH:MM` (seconds dropped), or null. */
export function parseLocalDateTime(value: string | null | undefined): string | null {
  const trimmed = (value ?? "").trim().slice(0, 16);
  const match = LOCAL_MINUTE.exec(trimmed);
  if (!match) return null;
  const [year, month, day, hour, minute] = match.slice(1).map(Number);
  if (year < 2000 || year > 2100 || hour > 23 || minute > 59) return null;
  const date = new Date(Date.UTC(year, month - 1, day));
  if (date.getUTCFullYear() !== year || date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day) return null;
  return trimmed;
}

const ZONE_LABELS: Record<string, string> = { "Asia/Jakarta": "WIB", "Asia/Makassar": "WITA", "Asia/Jayapura": "WIT" };

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "Mei", "Jun", "Jul", "Agu", "Sep", "Okt", "Nov", "Des"];

/** `2026-10-10T08:00` as "10 Okt 2026, 08.00", the way Studio writes dates. */
export function formatLocalMinute(value: string): string {
  const match = LOCAL_MINUTE.exec(value);
  if (!match) return value;
  const [, year, month, day, hour, minute] = match;
  return `${Number(day)} ${MONTHS[Number(month) - 1]} ${year}, ${hour}.${minute}`;
}

/** WIB, WITA or WIT for Indonesia's zones; any other zone by its name. */
export function zoneLabel(timeZone: string): string {
  return ZONE_LABELS[timeZone] ?? timeZone;
}
