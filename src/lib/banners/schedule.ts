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

/** The zone a store's schedule is read in when its own `timezone` is not a valid IANA name. */
export const DEFAULT_TIME_ZONE = "Asia/Jakarta";

/**
 * The zone to read a store's clock in. `stores.timezone` has no database check, so a row written outside
 * the app can hold "WIB", "" or "Asia/Jakarta " and make `Intl` throw. Such a zone falls back to
 * {@link DEFAULT_TIME_ZONE} with `fallback: true`; callers tell staff and log it rather than hide it.
 */
export function resolveTimeZone(timeZone: string | null | undefined): { timeZone: string; fallback: boolean } {
  if (timeZone) {
    try {
      new Intl.DateTimeFormat("en-GB", { timeZone });
      return { timeZone, fallback: false };
    } catch {
      // Not a zone Intl knows: the default below, flagged so the caller reports it.
    }
  }
  return { timeZone: DEFAULT_TIME_ZONE, fallback: true };
}

/**
 * The minute `now` reads on a wall clock in `timeZone`, as `YYYY-MM-DDTHH:MM`. An invalid zone reads as
 * {@link DEFAULT_TIME_ZONE}, so one bad store row cannot throw; callers that load stores resolve the
 * zone with {@link resolveTimeZone} first to report it.
 */
export function localMinute(now: Date, timeZone: string): string {
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone: resolveTimeZone(timeZone).timeZone,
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

/**
 * The phase over a set of store zones. Stores in different zones reach the start at different instants,
 * so it is running if it runs in any of them and scheduled if it is still ahead in any.
 */
export function combinedPhase(schedule: BannerSchedule, now: Date, timeZones: string[]): BannerPhase {
  const phases = (timeZones.length ? timeZones : [DEFAULT_TIME_ZONE]).map((zone) => bannerPhase(schedule, localMinute(now, zone)));
  return phases.includes("active") ? "active" : phases.includes("scheduled") ? "scheduled" : "ended";
}

/**
 * The line under Studio's phone preview: what guests at the chosen stores see now. It applies the same
 * gate as the guest menu (switched on, and inside the schedule in each store's own zone), and says so
 * when stores in different zones are on different sides of the start or end.
 */
export function describeSchedule(
  banner: { isActive: boolean; startsAt: string; endsAt: string },
  now: Date | null,
  timeZones: string[],
): string {
  if (!banner.isActive) return "Nonaktif: tamu tidak melihat banner ini.";
  const startsAt = parseLocalDateTime(banner.startsAt);
  const endsAt = banner.endsAt ? parseLocalDateTime(banner.endsAt) : null;
  if (!startsAt || !now) return "Isi jadwal untuk melihat kapan banner tampil.";
  const zones = timeZones.length ? timeZones : [DEFAULT_TIME_ZONE];
  const phases = zones.map((zone) => bannerPhase({ startsAt, endsAt }, localMinute(now, zone)));
  const running = zones.filter((_, i) => phases[i] === "active");
  if (running.length && running.length < zones.length) {
    return `Tampil sekarang di toko ${running.map(zoneLabel).join(", ")}, belum atau tidak lagi di toko ${zones.filter((_, i) => phases[i] !== "active").map(zoneLabel).join(", ")}.`;
  }
  if (running.length) return endsAt ? `Tampil sekarang, sampai ${formatLocalMinute(endsAt)}.` : "Tampil sekarang, tanpa tanggal selesai.";
  if (phases.includes("scheduled")) return `Mulai tampil ${formatLocalMinute(startsAt)}.`;
  return "Jadwalnya sudah lewat, jadi tamu tidak melihat banner ini.";
}

/** The Studio list filters. A banner can match several: switched off and still ahead is Terjadwal and Nonaktif. */
export type BannerFilter = "aktif" | "terjadwal" | "selesai" | "nonaktif";

/**
 * Which filters a banner matches. The list's chips, their counts and each row's labels all come from
 * this one rule. Aktif is what guests see now (on and running); Terjadwal and Selesai follow the schedule
 * whatever the switch says; Nonaktif is the switch.
 */
export function bannerFilters(phase: BannerPhase, isActive: boolean): BannerFilter[] {
  const filters: BannerFilter[] = [];
  if (isActive && phase === "active") filters.push("aktif");
  if (phase === "scheduled") filters.push("terjadwal");
  if (phase === "ended") filters.push("selesai");
  if (!isActive) filters.push("nonaktif");
  return filters;
}

/** ESB's minimum, kept so a merchant's existing banners carry over: both sides at least 500 px. */
export const BANNER_MIN_SIDE = 500;

/**
 * Width ÷ height a banner may have. The guest slide is 2:1 and crops from the centre: a square keeps
 * half its height and a 3:1 strip two thirds of its width. Anything taller or wider would lose most of it.
 */
export const BANNER_MIN_RATIO = 1;
export const BANNER_MAX_RATIO = 3;

/** Why a picture of this size cannot be a banner, or null when it can. Browser and server share it. */
export function bannerSizeProblem(width: number, height: number): string | null {
  if (width < BANNER_MIN_SIDE || height < BANNER_MIN_SIDE) {
    return `Gambar banner minimal ${BANNER_MIN_SIDE}×${BANNER_MIN_SIDE} px. Gambar ini ${width}×${height} px.`;
  }
  const ratio = width / height;
  if (ratio < BANNER_MIN_RATIO || ratio > BANNER_MAX_RATIO) {
    return `Gambar ini ${width}×${height} px. Lebar banner harus 1 sampai 3 kali tingginya (misalnya 1000×1000 sampai 1500×500), karena menu tamu memotongnya jadi 2:1.`;
  }
  return null;
}
