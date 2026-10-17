import { describe, expect, it } from "vitest";
import { dayParts, formatDay, formatStoreTime } from "@/lib/ordering/reservation-copy";

/*
 * The guest reservation page's dates in Indonesian. `Intl` falls back to the default locale for a
 * tag it does not know instead of throwing, so these pin the output, not only that the call works.
 */
describe("reservation dates", () => {
  it("reads in Indonesian on the Indonesian page", () => {
    expect(formatDay("2026-10-07", "id", "long")).toBe("Rabu, 7 Oktober 2026");
    expect(dayParts("2026-10-07", "id")).toEqual({ weekday: "Rab", dayMonth: "7 Okt" });
    expect(formatStoreTime("2026-10-07T10:00:00Z", "Asia/Jakarta", "id")).toBe("7 Okt, 17.00");
  });

  it("reads in English on the English page", () => {
    expect(formatDay("2026-10-07", "en", "long")).toBe("Wednesday, 7 October 2026");
    expect(dayParts("2026-10-07", "en")).toEqual({ weekday: "Wed", dayMonth: "7 Oct" });
  });
});
