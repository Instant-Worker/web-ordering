import { describe, expect, it } from "vitest";
import { addDays, weekdayOf, zonedInstant } from "@/server/stores/hours";
import { bookingDates, cancelUntil, freeTimes, peakGuests, pickTable, slotTimes, type Booking, type ReservationRules } from "@/server/reservations/slots";

const JKT = "Asia/Jakarta";
const rules: ReservationRules = {
  slotMinutes: 30,
  durationMinutes: 90,
  capacityMode: "per_slot",
  guestsPerSlot: 10,
  maxPartySize: 8,
  maxDaysAhead: 14,
  cancelBeforeMinutes: 120,
};
// Tuesday 6 October 2026, 15:10 in Jakarta.
const NOW = new Date("2026-10-06T15:10:00+07:00");
const at = (local: string, zone = "+07:00") => new Date(`${local}${zone}`);
const booking = (start: string, minutes: number, partySize: number, tableId: string | null = null): Booking => ({
  startsAt: at(start),
  endsAt: new Date(at(start).getTime() + minutes * 60_000),
  partySize,
  tableId,
});

describe("local dates", () => {
  it("turns a local date and minute into the instant in the store's zone", () => {
    expect(zonedInstant("2026-10-06", 19 * 60, JKT).toISOString()).toBe("2026-10-06T12:00:00.000Z");
    expect(zonedInstant("2026-10-06", 19 * 60, "Asia/Makassar").toISOString()).toBe("2026-10-06T11:00:00.000Z");
    expect(zonedInstant("2026-10-07", 0, "Asia/Jayapura").toISOString()).toBe("2026-10-06T15:00:00.000Z");
  });

  it("moves dates across months and names the weekday", () => {
    expect(addDays("2026-10-31", 1)).toBe("2026-11-01");
    expect(weekdayOf("2026-10-06")).toBe(2);
    expect(weekdayOf("2026-10-11")).toBe(7);
    expect(bookingDates("2026-10-06", 2)).toEqual(["2026-10-06", "2026-10-07", "2026-10-08"]);
    expect(bookingDates("2026-10-06", 0)).toEqual(["2026-10-06"]);
  });
});

describe("slot times", () => {
  const evening = [{ day: 2, open: "17:00", close: "19:00" }];

  it("puts times on the grid inside the hours, after now", () => {
    const times = slotTimes({ rules, ranges: evening, closedDates: new Set(), timeZone: JKT, date: "2026-10-06", now: NOW });
    expect(times.map((t) => t.time)).toEqual(["17:00", "17:30", "18:00", "18:30"]);
    expect(times[0].at.toISOString()).toBe("2026-10-06T10:00:00.000Z");
    const later = slotTimes({ rules, ranges: evening, closedDates: new Set(), timeZone: JKT, date: "2026-10-06", now: at("2026-10-06T17:30:00") });
    expect(later.map((t) => t.time)).toEqual(["18:00", "18:30"]);
  });

  it("follows the interval and a range past midnight", () => {
    const late = [{ day: 2, open: "22:00", close: "01:00" }];
    const hourly = { ...rules, slotMinutes: 60 };
    expect(slotTimes({ rules: hourly, ranges: late, closedDates: new Set(), timeZone: JKT, date: "2026-10-06", now: NOW }).map((t) => t.time)).toEqual([
      "22:00",
      "23:00",
    ]);
    // Wednesday's 00:00 belongs to Tuesday's range.
    expect(slotTimes({ rules: hourly, ranges: late, closedDates: new Set(), timeZone: JKT, date: "2026-10-07", now: NOW }).map((t) => t.time)).toEqual([
      "00:00",
    ]);
  });

  it("has no times on a closure date, without hours, past the days ahead or with an unknown interval", () => {
    const base = { rules, ranges: evening, timeZone: JKT, now: NOW };
    expect(slotTimes({ ...base, closedDates: new Set(["2026-10-06"]), date: "2026-10-06" })).toEqual([]);
    expect(slotTimes({ ...base, ranges: [], closedDates: new Set(), date: "2026-10-06" })).toEqual([]);
    expect(slotTimes({ ...base, closedDates: new Set(), date: "2026-10-27" })).toEqual([]);
    expect(slotTimes({ ...base, closedDates: new Set(), date: "2026-10-05" })).toEqual([]);
    expect(slotTimes({ ...base, rules: { ...rules, slotMinutes: 20 }, closedDates: new Set(), date: "2026-10-06" })).toEqual([]);
    expect(slotTimes({ ...base, closedDates: new Set(), date: "2026-10-20" }).length).toBe(4);
  });
});

describe("capacity", () => {
  it("counts the busiest moment of a window, not every booking that touches it", () => {
    const bookings = [booking("2026-10-06T17:00:00", 90, 4), booking("2026-10-06T18:30:00", 90, 5), booking("2026-10-06T19:00:00", 60, 3)];
    // 17:30–19:00 sees the first booking only until 18:30, then the second: never both.
    expect(peakGuests(bookings, at("2026-10-06T17:30:00"), at("2026-10-06T19:00:00"))).toBe(5);
    expect(peakGuests(bookings, at("2026-10-06T18:00:00"), at("2026-10-06T19:30:00"))).toBe(8);
    // A booking ending exactly when the window starts does not count.
    expect(peakGuests(bookings, at("2026-10-06T20:00:00"), at("2026-10-06T21:00:00"))).toBe(0);
  });

  it("marks a time free only when the party fits for the whole duration", () => {
    const times = [17, 18, 19].map((h) => ({ at: at(`2026-10-06T${h}:00:00`), time: `${h}:00` }));
    const bookings = [booking("2026-10-06T18:30:00", 90, 7)];
    const free = freeTimes({ rules, times, bookings, tables: [], partySize: 4 });
    // 17:00–18:30 ends as the party of 7 arrives; the later times would seat 11 of 10.
    expect(free.map((t) => [t.time, t.available])).toEqual([
      ["17:00", true],
      ["18:00", false],
      ["19:00", false],
    ]);
    expect(freeTimes({ rules, times, bookings, tables: [], partySize: 3 }).every((t) => t.available)).toBe(true);
    expect(freeTimes({ rules, times, bookings: [], tables: [], partySize: 9 }).some((t) => t.available)).toBe(false);
    expect(freeTimes({ rules, times, bookings: [], tables: [], partySize: 0 }).some((t) => t.available)).toBe(false);
  });

  it("gives a per-table booking the smallest free table that seats the party", () => {
    const tables = [
      { id: "t6", code: "6", capacity: 6 },
      { id: "t2", code: "2", capacity: 2 },
      { id: "t4", code: "4", capacity: 4 },
      { id: "t4b", code: "10", capacity: 4 },
    ];
    const start = at("2026-10-06T18:00:00");
    const end = at("2026-10-06T19:30:00");
    expect(pickTable(tables, [], start, end, 3)?.id).toBe("t4");
    expect(pickTable(tables, [booking("2026-10-06T17:00:00", 90, 4, "t4")], start, end, 3)?.id).toBe("t4b");
    expect(pickTable(tables, [booking("2026-10-06T16:00:00", 120, 4, "t4")], start, end, 3)?.id).toBe("t4");
    expect(pickTable(tables, [], start, end, 7)).toBeNull();
    const perTable = { ...rules, capacityMode: "per_table" as const, guestsPerSlot: null };
    const [slot] = freeTimes({ rules: perTable, times: [{ at: start, time: "18:00" }], bookings: [], tables, partySize: 5 });
    expect(slot).toMatchObject({ available: true, tableId: "t6" });
  });

  it("sets the cancel deadline before the start", () => {
    expect(cancelUntil(at("2026-10-06T19:00:00"), 120).toISOString()).toBe("2026-10-06T10:00:00.000Z");
  });
});
