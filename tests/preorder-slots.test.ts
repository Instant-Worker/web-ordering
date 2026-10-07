import { describe, expect, it } from "vitest";
import { DEFAULT_PREORDER, checkPickup, kitchenReleaseAt, preorderSlots, zonedInstant, type PreorderSettings } from "@/server/order/preorder";
import type { HoursRange } from "@/server/stores/hours";
import { dayChipName, dayLabel, formatPickup, groupSlotsByDay, shortDate, storeToday } from "@/lib/ordering/pickup";

// Nostro's hours: 07:00 to 22:00 every day.
const DAILY: HoursRange[] = [1, 2, 3, 4, 5, 6, 7].map((day) => ({ day, open: "07:00", close: "22:00" }));
const ON: PreorderSettings = { ...DEFAULT_PREORDER, enabled: true, maxDaysAhead: 2, slotMinutes: 30, leadMinutes: 30 };
// Tuesday 6 October 2026, 10:05 in Jakarta.
const NOW = new Date("2026-10-06T10:05:00+07:00");

const slots = (overrides: Partial<Parameters<typeof preorderSlots>[0]> = {}) =>
  preorderSlots({ settings: ON, ranges: DAILY, closedDates: new Set(), timeZone: "Asia/Jakarta", now: NOW, ...overrides });
const times = (list: ReturnType<typeof preorderSlots>, date: string) => list.filter((slot) => slot.date === date).map((slot) => slot.time);

describe("preorderSlots", () => {
  it("offers slots on the grid inside opening hours, from the lead time on, through the last day allowed", () => {
    const list = slots();
    // 10:05 plus 30 minutes is 10:35, so the first slot is 11:00; the last one starts before 22:00.
    expect(times(list, "2026-10-06")[0]).toBe("11:00");
    expect(times(list, "2026-10-06").at(-1)).toBe("21:30");
    expect(times(list, "2026-10-07")).toHaveLength(30);
    expect(times(list, "2026-10-08")).toHaveLength(30);
    expect(list.some((slot) => slot.date === "2026-10-09")).toBe(false);
    expect(list[0].at.toISOString()).toBe("2026-10-06T04:00:00.000Z");
  });

  it("never offers a slot in the past or inside the lead time", () => {
    const list = slots({ settings: { ...ON, leadMinutes: 120 } });
    expect(list.every((slot) => slot.at.getTime() >= NOW.getTime() + 120 * 60_000)).toBe(true);
    expect(times(list, "2026-10-06")[0]).toBe("12:30");
  });

  it("keeps to today when no days ahead are allowed, and offers nothing once today's hours are over", () => {
    expect(new Set(slots({ settings: { ...ON, maxDaysAhead: 0 } }).map((slot) => slot.date))).toEqual(new Set(["2026-10-06"]));
    expect(slots({ settings: { ...ON, maxDaysAhead: 0 }, now: new Date("2026-10-06T21:45:00+07:00") })).toEqual([]);
  });

  it("caps the days ahead at 14 whatever is stored", () => {
    const list = slots({ settings: { ...ON, maxDaysAhead: 40, slotMinutes: 60 } });
    expect(list.at(-1)?.date).toBe("2026-10-20");
  });

  it("skips a closure date and a day without hours", () => {
    const noWednesday = DAILY.filter((range) => range.day !== 3);
    expect(times(slots({ closedDates: new Set(["2026-10-07"]) }), "2026-10-07")).toEqual([]);
    expect(times(slots({ ranges: noWednesday }), "2026-10-07")).toEqual([]);
    expect(times(slots({ ranges: noWednesday }), "2026-10-08")).toHaveLength(30);
  });

  it("follows a range past midnight into the next day, and a closure closes that night too", () => {
    const lateFriday: HoursRange[] = [{ day: 5, open: "18:00", close: "02:00" }];
    const friday = new Date("2026-10-09T12:00:00+07:00");
    const list = slots({ ranges: lateFriday, now: friday, settings: { ...ON, slotMinutes: 60, maxDaysAhead: 1 } });
    expect(times(list, "2026-10-09")).toEqual(["18:00", "19:00", "20:00", "21:00", "22:00", "23:00"]);
    expect(times(list, "2026-10-10")).toEqual(["00:00", "01:00"]);
    const closedSaturday = slots({ ranges: lateFriday, now: friday, closedDates: new Set(["2026-10-10"]), settings: { ...ON, slotMinutes: 60, maxDaysAhead: 1 } });
    expect(times(closedSaturday, "2026-10-10")).toEqual([]);
  });

  it("reads hours in the store's zone: the same local times are an hour apart in WIB and WITA", () => {
    const wib = slots({ timeZone: "Asia/Jakarta", settings: { ...ON, maxDaysAhead: 1 } });
    const wita = slots({ timeZone: "Asia/Makassar", settings: { ...ON, maxDaysAhead: 1 } });
    const wibTomorrow = wib.find((slot) => slot.date === "2026-10-07")!;
    const witaTomorrow = wita.find((slot) => slot.date === "2026-10-07")!;
    expect([wibTomorrow.time, witaTomorrow.time]).toEqual(["07:00", "07:00"]);
    expect(wibTomorrow.at.toISOString()).toBe("2026-10-07T00:00:00.000Z");
    expect(witaTomorrow.at.toISOString()).toBe("2026-10-06T23:00:00.000Z");
    // 10:05 WIB is 11:05 WITA: the first WITA slot today is 12:00 local.
    expect(times(wita, "2026-10-06")[0]).toBe("12:00");
  });

  it("uses the local date at the store, not UTC, near midnight", () => {
    // 00:30 WIB on Wednesday is still Tuesday in UTC.
    const list = slots({ ranges: [], now: new Date("2026-10-07T00:30:00+07:00"), settings: { ...ON, maxDaysAhead: 0, leadMinutes: 0 } });
    expect(list[0]).toMatchObject({ date: "2026-10-07", time: "00:30" });
  });

  it("offers nothing when pre-order is off or the interval is not one Studio allows", () => {
    expect(slots({ settings: { ...ON, enabled: false } })).toEqual([]);
    expect(slots({ settings: { ...ON, slotMinutes: 7 } })).toEqual([]);
  });
});

describe("zonedInstant and kitchenReleaseAt", () => {
  it("turns a local time into the right instant in WIB, WITA and WIT", () => {
    expect(zonedInstant("2026-10-07", 9 * 60, "Asia/Jakarta").toISOString()).toBe("2026-10-07T02:00:00.000Z");
    expect(zonedInstant("2026-10-07", 9 * 60, "Asia/Makassar").toISOString()).toBe("2026-10-07T01:00:00.000Z");
    expect(zonedInstant("2026-10-07", 9 * 60, "Asia/Jayapura").toISOString()).toBe("2026-10-07T00:00:00.000Z");
  });

  it("releases the kitchen ticket the store's kitchen minutes before pickup", () => {
    expect(kitchenReleaseAt(new Date("2026-10-07T02:00:00Z"), 30).toISOString()).toBe("2026-10-07T01:30:00.000Z");
  });
});

describe("pickup labels on the guest page", () => {
  it("groups slots by the store's date and names today and tomorrow", () => {
    const days = groupSlotsByDay([
      { at: "2026-10-06T04:00:00.000Z", date: "2026-10-06", time: "11:00" },
      { at: "2026-10-07T02:00:00.000Z", date: "2026-10-07", time: "09:00" },
      { at: "2026-10-07T02:30:00.000Z", date: "2026-10-07", time: "09:30" },
    ]);
    expect(days.map((d) => [d.date, d.slots.length])).toEqual([["2026-10-06", 1], ["2026-10-07", 2]]);
    const words = { today: "Hari ini", tomorrow: "Besok" };
    expect(dayChipName("2026-10-06", "2026-10-06", "id", words)).toBe("Hari ini");
    expect(dayChipName("2026-10-07", "2026-10-06", "id", words)).toBe("Besok");
    expect(dayChipName("2026-10-08", "2026-10-06", "en", words)).toBe("Thursday");
    expect(dayChipName("2026-10-10", "2026-10-06", "id", words)).toBe("Sabtu");
    // Two Saturdays fourteen days ahead share a chip name; the label on its own keeps them apart.
    expect(dayChipName("2026-10-17", "2026-10-06", "id", words)).toBe("Sabtu");
    expect(dayLabel("2026-10-10", "2026-10-06", "id", words)).toBe("Sabtu, 10 Okt");
    expect(dayLabel("2026-10-17", "2026-10-06", "id", words)).toBe("Sabtu, 17 Okt");
    expect(dayLabel("2026-10-06", "2026-10-06", "id", words)).toBe("Hari ini, 6 Okt");
    expect(dayLabel("2026-10-07", "2026-10-06", "en", { today: "Today", tomorrow: "Tomorrow" })).toBe("Tomorrow, 7 Oct");
    expect(shortDate("2026-10-10", "id")).toBe("10 Okt");
    expect(storeToday("Asia/Jakarta", new Date("2026-10-06T18:30:00Z"))).toBe("2026-10-07");
  });

  it("shows the pickup time in the store's zone, whatever the guest's", () => {
    expect(formatPickup("2026-10-07T02:00:00.000Z", "Asia/Jakarta", "id")).toBe("09.00, Rabu 7 Okt");
    expect(formatPickup("2026-10-07T02:00:00.000Z", "Asia/Makassar", "en")).toBe("10:00, Wednesday 7 Oct");
  });
});

describe("checkPickup", () => {
  const offered = slots();
  const slot = offered[3].at;

  it("treats no pickup time as an order for now", () => {
    expect(checkPickup(null, ON, offered)).toEqual({ ok: true, schedule: null });
    expect(checkPickup(null, null, [])).toEqual({ ok: true, schedule: null });
  });

  it("accepts an offered slot and sets the kitchen release from the store's lead", () => {
    expect(checkPickup(new Date(slot), { ...ON, kitchenMinutes: 45 }, offered)).toEqual({
      ok: true,
      schedule: { at: slot, releaseAt: new Date(slot.getTime() - 45 * 60_000) },
    });
  });

  it("refuses a pickup time when pre-order is off or not offered for the channel, rather than printing it now", () => {
    expect(checkPickup(slot, null, offered)).toEqual({ ok: false, reason: "not_offered" });
    expect(checkPickup(slot, { ...ON, enabled: false }, offered)).toEqual({ ok: false, reason: "not_offered" });
  });

  it("refuses a time that is not one of the offered slots", () => {
    expect(checkPickup(new Date(slot.getTime() + 60_000), ON, offered)).toEqual({ ok: false, reason: "slot_gone" });
    expect(checkPickup(slot, ON, [])).toEqual({ ok: false, reason: "slot_gone" });
  });
});
