import { describe, expect, it } from "vitest";
import {
  afterCloseOffset,
  chosenOffset,
  dueBusinessDate,
  isoWeekday,
  latestBusinessDate,
  localMidnight,
  offsetLabel,
  sendInstant,
} from "@/lib/owner-summary/schedule";

const at = (iso: string) => new Date(iso);

describe("daily summary schedule", () => {
  it("reads a chosen time as that evening, or the morning after before noon", () => {
    expect(chosenOffset("22:30")).toBe(22 * 60 + 30);
    expect(chosenOffset("01:00")).toBe(25 * 60);
    expect(offsetLabel(chosenOffset("01:00"))).toBe("01.00 (dini hari)");
    expect(offsetLabel(chosenOffset("21:15"))).toBe("21.15");
  });

  it("sends 30 minutes after the last store closes, a close past midnight included", () => {
    expect(afterCloseOffset([])).toBe(22 * 60);
    expect(afterCloseOffset([{ open: "07:00", close: "22:00" }, { open: "10:00", close: "21:00" }])).toBe(22 * 60 + 30);
    expect(afterCloseOffset([{ open: "07:00", close: "22:00" }, { open: "16:00", close: "01:00" }])).toBe(25 * 60 + 30);
  });

  it("finds local midnight in WIB and WITA", () => {
    expect(localMidnight("2026-10-16", "Asia/Jakarta").toISOString()).toBe("2026-10-15T17:00:00.000Z");
    expect(localMidnight("2026-10-16", "Asia/Makassar").toISOString()).toBe("2026-10-15T16:00:00.000Z");
    expect(sendInstant("2026-10-16", "Asia/Jakarta", 22 * 60 + 30).toISOString()).toBe("2026-10-16T15:30:00.000Z");
  });

  it("is due from the send time for six hours, for the right business date", () => {
    const evening = () => 22 * 60 + 30;
    expect(dueBusinessDate(at("2026-10-16T15:29:00Z"), "Asia/Jakarta", evening)).toBeNull();
    expect(dueBusinessDate(at("2026-10-16T15:30:00Z"), "Asia/Jakarta", evening)).toBe("2026-10-16");
    // 01:00 WIB the next day still belongs to the 16th.
    expect(dueBusinessDate(at("2026-10-16T18:00:00Z"), "Asia/Jakarta", evening)).toBe("2026-10-16");
    expect(dueBusinessDate(at("2026-10-16T21:31:00Z"), "Asia/Jakarta", evening)).toBeNull();
    const night = () => 25 * 60;
    // 01:00 WIB on the 17th summarises the 16th.
    expect(dueBusinessDate(at("2026-10-16T18:00:00Z"), "Asia/Jakarta", night)).toBe("2026-10-16");
    expect(dueBusinessDate(at("2026-10-16T12:00:00Z"), "Asia/Jakarta", night)).toBeNull();
  });

  it("uses each weekday's own hours", () => {
    // Friday 2026-10-16 closes at 23:00, other days at 21:00.
    const offsetFor = (date: string) => afterCloseOffset([{ open: "08:00", close: isoWeekday(date) === 5 ? "23:00" : "21:00" }]);
    expect(isoWeekday("2026-10-16")).toBe(5);
    expect(dueBusinessDate(at("2026-10-16T14:45:00Z"), "Asia/Jakarta", offsetFor)).toBeNull();
    expect(dueBusinessDate(at("2026-10-16T16:30:00Z"), "Asia/Jakarta", offsetFor)).toBe("2026-10-16");
  });

  it("previews the latest day whose summary went out", () => {
    const evening = () => 22 * 60;
    expect(latestBusinessDate(at("2026-10-16T05:00:00Z"), "Asia/Jakarta", evening)).toBe("2026-10-15");
    expect(latestBusinessDate(at("2026-10-16T15:00:00Z"), "Asia/Jakarta", evening)).toBe("2026-10-16");
  });
});
