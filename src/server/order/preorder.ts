import { localClock, rangesContain, type HoursRange } from "@/server/stores/hours";

/*
 * Pickup slots for a scheduled takeaway order (ADR-043). Pure, so the hours, closure, time-zone and
 * lead-time rules are tested without a database. The guest page only shows these slots; placement
 * computes them again and accepts an instant only when it is one of them.
 */

export const PREORDER_SLOT_MINUTES = [15, 30, 60] as const;
export const PREORDER_MAX_DAYS = 14;
export const PREORDER_LEAD_MAX = 1440;
export const PREORDER_KITCHEN_MAX = 240;

export interface PreorderSettings {
  enabled: boolean;
  /** 0 = today only. */
  maxDaysAhead: number;
  slotMinutes: number;
  /** A slot must be at least this far from now. */
  leadMinutes: number;
  /** The kitchen ticket and the POS push go this long before pickup. */
  kitchenMinutes: number;
}

export const DEFAULT_PREORDER: PreorderSettings = { enabled: false, maxDaysAhead: 0, slotMinutes: 15, leadMinutes: 30, kitchenMinutes: 30 };

export interface PickupSlot {
  at: Date;
  /** Local date, YYYY-MM-DD. */
  date: string;
  /** Local time, HH:MM. */
  time: string;
}

/** Minutes the zone is ahead of UTC at an instant. */
function offsetMinutes(timeZone: string, at: Date): number {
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

/** The instant of a local date and minute in a zone. Indonesian zones have no DST; the second pass covers zones that do. */
export function zonedInstant(date: string, minute: number, timeZone: string): Date {
  const [y, m, d] = date.split("-").map(Number);
  const naive = Date.UTC(y, m - 1, d, 0, minute);
  let at = naive - offsetMinutes(timeZone, new Date(naive)) * 60_000;
  at = naive - offsetMinutes(timeZone, new Date(at)) * 60_000;
  return new Date(at);
}

function addDays(date: string, days: number): string {
  const [y, m, d] = date.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d + days)).toISOString().slice(0, 10);
}

/** 1 = Monday ... 7 = Sunday, as in `store_hours`. */
function weekday(date: string): number {
  const [y, m, d] = date.split("-").map(Number);
  return ((new Date(Date.UTC(y, m - 1, d)).getUTCDay() + 6) % 7) + 1;
}

const pad = (value: number) => String(value).padStart(2, "0");

/**
 * Every pickup slot from now to the last day allowed: on the slot grid from local midnight, inside the
 * opening hours (none set means always open), not on a closure date, and at least the lead time away.
 */
export function preorderSlots(input: {
  settings: PreorderSettings;
  ranges: readonly HoursRange[];
  closedDates: ReadonlySet<string>;
  timeZone: string;
  now: Date;
}): PickupSlot[] {
  const { settings, ranges, closedDates, timeZone, now } = input;
  if (!settings.enabled || !PREORDER_SLOT_MINUTES.includes(settings.slotMinutes as 15)) return [];
  const earliest = now.getTime() + settings.leadMinutes * 60_000;
  const today = localClock(now, timeZone).date;
  const slots: PickupSlot[] = [];
  for (let offset = 0; offset <= Math.min(settings.maxDaysAhead, PREORDER_MAX_DAYS); offset++) {
    const date = addDays(today, offset);
    if (closedDates.has(date)) continue;
    const day = weekday(date);
    for (let minute = 0; minute < 1440; minute += settings.slotMinutes) {
      if (ranges.length && !rangesContain(ranges, { day, minute })) continue;
      const at = zonedInstant(date, minute, timeZone);
      if (at.getTime() < earliest) continue;
      slots.push({ at, date, time: `${pad(Math.floor(minute / 60))}:${pad(minute % 60)}` });
    }
  }
  return slots;
}

/** When a scheduled order's kitchen ticket and POS push may go. */
export function kitchenReleaseAt(scheduledAt: Date, kitchenMinutes: number): Date {
  return new Date(scheduledAt.getTime() - kitchenMinutes * 60_000);
}

/** The number fields of Studio's pre-order form, with the range each one takes. */
export const PREORDER_FORM_FIELDS = [
  { name: "preorderMaxDays", key: "maxDaysAhead", label: "Maksimal hari ke depan", min: 0, max: PREORDER_MAX_DAYS, unit: "hari" },
  { name: "preorderLead", key: "leadMinutes", label: "Waktu siap minimal", min: 0, max: PREORDER_LEAD_MAX, unit: "menit" },
  { name: "preorderKitchen", key: "kitchenMinutes", label: "Kirim ke dapur", min: 0, max: PREORDER_KITCHEN_MAX, unit: "menit" },
] as const;

export type PreorderFormField = (typeof PREORDER_FORM_FIELDS)[number]["name"] | "preorderSlot";

/**
 * Reads Studio's pre-order form. Each field is checked against its own range, and a refusal names the
 * field, so the form shows the message on it rather than only at the top. saveStoreChannel checks the
 * same ranges again (checkPreorder).
 */
export function parsePreorderForm(
  get: (name: string) => string | null,
): { ok: true; settings: PreorderSettings } | { ok: false; field: PreorderFormField; message: string } {
  const numbers: Partial<Record<(typeof PREORDER_FORM_FIELDS)[number]["key"], number>> = {};
  for (const field of PREORDER_FORM_FIELDS) {
    const text = (get(field.name) ?? "").trim();
    const value = /^\d{1,5}$/.test(text) ? Number(text) : NaN;
    if (!(value >= field.min && value <= field.max)) {
      return { ok: false, field: field.name, message: `${field.label} diisi angka bulat ${field.min} sampai ${field.max} ${field.unit}.` };
    }
    numbers[field.key] = value;
  }
  const slotMinutes = Number((get("preorderSlot") ?? "").trim());
  if (!PREORDER_SLOT_MINUTES.includes(slotMinutes as 15)) {
    return { ok: false, field: "preorderSlot", message: `Jarak slot pilih ${PREORDER_SLOT_MINUTES.join(", ").replace(/, (\d+)$/, " atau $1")} menit.` };
  }
  return {
    ok: true,
    settings: {
      enabled: get("preorderEnabled") === "on",
      maxDaysAhead: numbers.maxDaysAhead!,
      slotMinutes,
      leadMinutes: numbers.leadMinutes!,
      kitchenMinutes: numbers.kitchenMinutes!,
    },
  };
}

/** A pickup time the server accepted, and when the kitchen and POS get the order. */
export interface PickupSchedule {
  at: Date;
  releaseAt: Date;
}

/**
 * Decides a requested pickup time against what the store offers right now. No request means an order
 * for now. A request when pre-order is off (or the channel is not takeaway, so `preorder` is null) is
 * refused as `not_offered`, never treated as an order for now; one that is not an offered slot is
 * `slot_gone`. Guest checkout and the Counter each map the refusal to their own error.
 */
export function checkPickup(
  requested: Date | null,
  preorder: PreorderSettings | null,
  slots: readonly PickupSlot[],
): { ok: true; schedule: PickupSchedule | null } | { ok: false; reason: "not_offered" | "slot_gone" } {
  if (requested === null) return { ok: true, schedule: null };
  if (preorder === null || !preorder.enabled) return { ok: false, reason: "not_offered" };
  if (!slots.some((slot) => slot.at.getTime() === requested.getTime())) return { ok: false, reason: "slot_gone" };
  return { ok: true, schedule: { at: requested, releaseAt: kitchenReleaseAt(requested, preorder.kitchenMinutes) } };
}
