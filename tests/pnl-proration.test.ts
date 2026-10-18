import { describe, expect, it } from "vitest";
import { costInPeriod, daysInMonth, monthShare, periodMonths } from "@/lib/pnl/proration";

const monthly = (amount: number, startsOn = "2020-01-01", endsOn: string | null = null) => ({ amount, recurrence: "monthly" as const, startsOn, endsOn });

describe("monthly cost proration (ADR-052)", () => {
  it("gives 1-15 October of Rp6.000.000 rent as Rp2.903.226 (QA-151-03)", () => {
    expect(costInPeriod(monthly(6_000_000), "2026-10-01", "2026-10-15")).toBe(2_903_226);
    expect(costInPeriod(monthly(6_000_000), "2026-10-16", "2026-10-31")).toBe(3_096_774);
  });

  it("splits every month into day parts that add up to the monthly amount exactly", () => {
    const amounts = [1, 7, 29, 999, 1_250_000, 6_000_000, 33_333_333, 99_999_999_999];
    for (const amount of amounts) {
      for (const [year, month] of [[2026, 2], [2028, 2], [2026, 4], [2026, 10]]) {
        const days = daysInMonth(year, month);
        let sum = 0;
        for (let d = 1; d <= days; d += 1) {
          const part = monthShare(amount, year, month, d, d);
          expect(part).toBeGreaterThanOrEqual(0);
          sum += part;
        }
        expect(sum).toBe(amount);
        expect(costInPeriod(monthly(amount), `${year}-${String(month).padStart(2, "0")}-01`, `${year}-${String(month).padStart(2, "0")}-${days}`)).toBe(amount);
      }
    }
  });

  it("adds any split of a period up to the whole, so a week by week report equals the month", () => {
    const cost = monthly(7_777_777);
    const weeks = [
      ["2026-10-01", "2026-10-07"],
      ["2026-10-08", "2026-10-14"],
      ["2026-10-15", "2026-10-21"],
      ["2026-10-22", "2026-10-31"],
    ];
    expect(weeks.reduce((sum, [from, to]) => sum + costInPeriod(cost, from, to), 0)).toBe(7_777_777);
  });

  it("rounds half up", () => {
    expect(monthShare(1, 2026, 10, 1, 15)).toBe(0); // 15/31 = 0,48
    expect(monthShare(1, 2026, 10, 1, 16)).toBe(1); // 16/31 = 0,52
    expect(monthShare(3, 2026, 2, 1, 14)).toBe(2); // 3 × 14/28 = 1,5 rounds up
  });

  it("crosses months and years, and stays inside the cost's own dates", () => {
    const cost = monthly(3_100_000, "2026-12-20", "2027-01-10");
    // 20-31 Dec: 12 of 31 days; 1-10 Jan: 10 of 31 days.
    expect(costInPeriod(cost, "2026-12-01", "2027-01-31")).toBe(1_200_000 + 1_000_000);
    expect(costInPeriod(cost, "2026-11-01", "2026-12-19")).toBe(0);
    expect(costInPeriod(cost, "2027-01-11", "2027-02-28")).toBe(0);
    expect(costInPeriod(monthly(2_800_000, "2026-02-15"), "2026-02-01", "2026-02-28")).toBe(1_400_000);
  });

  it("counts a one-off cost whole on its date only", () => {
    const once = { amount: 1_250_000, recurrence: "once" as const, startsOn: "2026-10-05", endsOn: null };
    expect(costInPeriod(once, "2026-10-01", "2026-10-05")).toBe(1_250_000);
    expect(costInPeriod(once, "2026-10-06", "2026-10-31")).toBe(0);
  });

  it("refuses a fractional amount or days outside the month", () => {
    expect(() => monthShare(10.5, 2026, 10, 1, 1)).toThrow();
    expect(() => monthShare(10, 2026, 2, 1, 29)).toThrow();
  });

  it("names the months and days a period covers", () => {
    expect(periodMonths("2026-10-01", "2026-10-16")).toEqual([{ month: "2026-10", days: 16, of: 31 }]);
    expect(periodMonths("2026-12-30", "2027-01-02")).toEqual([
      { month: "2026-12", days: 2, of: 31 },
      { month: "2027-01", days: 2, of: 31 },
    ]);
  });
});
