import { addDays, localClock, rangesContain, weekdayOf, zonedInstant, type HoursRange } from "@/server/stores/hours";

/*
 * Reservation times and capacity (ADR-046). Pure, so the grid, time-zone, closure and capacity rules
 * are tested without a database. The guest page and the booking both decide what is free through
 * `freeTimes`, so a time shown as free is exactly a time the server accepts.
 */

export const SLOT_MINUTES = [15, 30, 60] as const;
export const CAPACITY_MODES = ["per_slot", "per_table"] as const;
export type CapacityMode = (typeof CAPACITY_MODES)[number];

export interface ReservationRules {
  slotMinutes: number;
  durationMinutes: number;
  capacityMode: CapacityMode;
  /** Required for per_slot: people seated at any one moment. */
  guestsPerSlot: number | null;
  maxPartySize: number;
  /** 0 = today only. */
  maxDaysAhead: number;
  cancelBeforeMinutes: number;
}

export interface Booking {
  startsAt: Date;
  endsAt: Date;
  partySize: number;
  tableId: string | null;
}

export interface SeatTable {
  id: string;
  code: string;
  capacity: number;
}

export interface SlotTime {
  at: Date;
  /** Local time, HH:MM. */
  time: string;
}

export interface FreeTime extends SlotTime {
  available: boolean;
  /** The table a per-table booking at this time would get. */
  tableId: string | null;
}

const pad = (value: number) => String(value).padStart(2, "0");

/** The local dates a guest may pick, from today to the last day allowed. */
export function bookingDates(today: string, maxDaysAhead: number): string[] {
  return Array.from({ length: maxDaysAhead + 1 }, (_, offset) => addDays(today, offset));
}

/**
 * Start times on one local date: on the slot grid from local midnight, inside the reservation hours,
 * not on a closure date, after `now`, and within the days ahead allowed. No hours means no times.
 */
export function slotTimes(input: {
  rules: Pick<ReservationRules, "slotMinutes" | "maxDaysAhead">;
  ranges: readonly HoursRange[];
  closedDates: ReadonlySet<string>;
  timeZone: string;
  date: string;
  now: Date;
}): SlotTime[] {
  const { rules, ranges, closedDates, timeZone, date, now } = input;
  if (!(SLOT_MINUTES as readonly number[]).includes(rules.slotMinutes)) return [];
  if (!bookingDates(localClock(now, timeZone).date, rules.maxDaysAhead).includes(date)) return [];
  if (closedDates.has(date) || ranges.length === 0) return [];
  const day = weekdayOf(date);
  const times: SlotTime[] = [];
  for (let minute = 0; minute < 1440; minute += rules.slotMinutes) {
    if (!rangesContain(ranges, { day, minute })) continue;
    const at = zonedInstant(date, minute, timeZone);
    if (at.getTime() <= now.getTime()) continue;
    times.push({ at, time: `${pad(Math.floor(minute / 60))}:${pad(minute % 60)}` });
  }
  return times;
}

const overlaps = (booking: Booking, start: number, end: number) => booking.startsAt.getTime() < end && booking.endsAt.getTime() > start;

/** The most people seated at any moment between start and end, counting only the bookings given. */
export function peakGuests(bookings: readonly Booking[], start: Date, end: Date): number {
  const from = start.getTime();
  const to = end.getTime();
  const relevant = bookings.filter((booking) => overlaps(booking, from, to));
  // The count only rises where a booking starts, so the peak is at the window's start or at one of those.
  const points = [from, ...relevant.map((b) => b.startsAt.getTime()).filter((t) => t > from && t < to)];
  let peak = 0;
  for (const point of points) {
    const seated = relevant
      .filter((b) => b.startsAt.getTime() <= point && b.endsAt.getTime() > point)
      .reduce((sum, b) => sum + b.partySize, 0);
    peak = Math.max(peak, seated);
  }
  return peak;
}

/** The smallest table with enough seats that no booking holds during the window, by code on a tie. */
export function pickTable(tables: readonly SeatTable[], bookings: readonly Booking[], start: Date, end: Date, partySize: number): SeatTable | null {
  const from = start.getTime();
  const to = end.getTime();
  const taken = new Set(bookings.filter((b) => b.tableId && overlaps(b, from, to)).map((b) => b.tableId));
  const fits = tables
    .filter((table) => table.capacity >= partySize && !taken.has(table.id))
    .sort((a, b) => a.capacity - b.capacity || a.code.length - b.code.length || a.code.localeCompare(b.code));
  return fits[0] ?? null;
}

/**
 * Each start time on a date with whether a party fits: per slot, the busiest moment of the booking's
 * duration plus the party stays within the limit; per table, a free table with enough seats exists.
 * A party above the store's largest allowed party fits nowhere.
 */
export function freeTimes(input: {
  rules: ReservationRules;
  times: readonly SlotTime[];
  bookings: readonly Booking[];
  tables: readonly SeatTable[];
  partySize: number;
}): FreeTime[] {
  const { rules, times, bookings, tables, partySize } = input;
  const partyOk = Number.isInteger(partySize) && partySize >= 1 && partySize <= rules.maxPartySize;
  return times.map((slot) => {
    const end = new Date(slot.at.getTime() + rules.durationMinutes * 60_000);
    if (!partyOk) return { ...slot, available: false, tableId: null };
    if (rules.capacityMode === "per_table") {
      const table = pickTable(tables, bookings, slot.at, end, partySize);
      return { ...slot, available: table !== null, tableId: table?.id ?? null };
    }
    const limit = rules.guestsPerSlot ?? 0;
    return { ...slot, available: peakGuests(bookings, slot.at, end) + partySize <= limit, tableId: null };
  });
}

/** Until when the guest may cancel from the link. */
export function cancelUntil(startsAt: Date, cancelBeforeMinutes: number): Date {
  return new Date(startsAt.getTime() - cancelBeforeMinutes * 60_000);
}
