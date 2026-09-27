import { describe, expect, it } from "vitest";
import { addMonths } from "@/server/crm/dates";
import { windowStart } from "@/server/crm/program";

/** A wall-clock time in Jakarta (UTC+7) as a Date. */
const wib = (local: string) => new Date(`${local}+07:00`);

describe("addMonths on the Jakarta calendar", () => {
  it("caps the day at the end of a shorter month instead of spilling into the next", () => {
    expect(addMonths(wib("2026-01-31T10:00:00"), 1)).toEqual(wib("2026-02-28T10:00:00"));
    expect(addMonths(wib("2028-01-31T10:00:00"), 1)).toEqual(wib("2028-02-29T10:00:00"));
    expect(addMonths(wib("2026-03-31T10:00:00"), 1)).toEqual(wib("2026-04-30T10:00:00"));
    expect(addMonths(wib("2026-08-31T23:59:00"), 1)).toEqual(wib("2026-09-30T23:59:00"));
  });

  it("goes back the same way", () => {
    expect(addMonths(wib("2026-03-31T10:00:00"), -1)).toEqual(wib("2026-02-28T10:00:00"));
    expect(addMonths(wib("2028-03-30T08:00:00"), -1)).toEqual(wib("2028-02-29T08:00:00"));
    expect(addMonths(wib("2026-05-31T00:30:00"), -3)).toEqual(wib("2026-02-28T00:30:00"));
  });

  it("crosses years and keeps ordinary days as they are", () => {
    expect(addMonths(wib("2025-12-31T09:00:00"), 2)).toEqual(wib("2026-02-28T09:00:00"));
    expect(addMonths(wib("2026-03-02T11:00:00"), 12)).toEqual(wib("2027-03-02T11:00:00"));
    expect(addMonths(wib("2026-01-15T11:00:00"), -13)).toEqual(wib("2024-12-15T11:00:00"));
    expect(addMonths(wib("2024-02-29T11:00:00"), 12)).toEqual(wib("2025-02-28T11:00:00"));
    expect(addMonths(wib("2026-06-10T11:00:00"), 0)).toEqual(wib("2026-06-10T11:00:00"));
  });

  it("counts the day in Jakarta, not in UTC", () => {
    // 31 January 23:30 UTC is already 1 February in Jakarta, so one month later is 1 March there.
    expect(addMonths(new Date("2026-01-31T23:30:00Z"), 1)).toEqual(wib("2026-03-01T06:30:00"));
    // 31 March 00:30 in Jakarta is still 30 March in UTC; the Jakarta day is what is capped.
    expect(addMonths(wib("2026-03-31T00:30:00"), -1)).toEqual(wib("2026-02-28T00:30:00"));
  });

  it("is what the tier window uses", () => {
    expect(windowStart(wib("2026-03-31T12:00:00"), 1)).toEqual(wib("2026-02-28T12:00:00"));
    expect(windowStart(wib("2026-03-31T12:00:00"), 12)).toEqual(wib("2025-03-31T12:00:00"));
  });
});
