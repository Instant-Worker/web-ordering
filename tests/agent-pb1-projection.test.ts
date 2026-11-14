import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
vi.mock("@/server/db/client", () => ({ getDb: () => ({}) }));
const pb1Report = vi.fn();
vi.mock("@/server/reports/pb1", () => ({ pb1Report: (...a: unknown[]) => pb1Report(...a) }));
const { buildPb1Projection, PROJECTION_METHOD } = await import("@/server/agent/tools/pb1-projection");

/* The PB1 projection (AGT-03): an estimate from the finished days, in integer rupiah, flagged as an estimate. */
describe("the PB1 projection", () => {
  const scope = { merchantId: "m", storeIds: null };

  it("scales the tax of the finished days to the whole month, rounded down, and flags it as an estimate", async () => {
    pb1Report.mockResolvedValue({ taxAmount: 1_000_003 });
    const table = await buildPb1Projection({} as never, scope, "kedai", "2026-11-11", new Date("2026-11-11T03:00:00Z"));
    // 10 finished days (1 to 10 Nov), 30 days in November.
    expect(table.estimate?.method).toBe(PROJECTION_METHOD);
    expect(table.range).toEqual({ from: "2026-11-01", to: "2026-11-10" });
    expect(table.rows).toEqual([
      { label: "Tercatat sampai kemarin", days: 10, tax: 1_000_003 },
      { label: "Rata-rata per hari", days: 1, tax: 100_000 },
      { label: "Proyeksi satu bulan (estimasi)", days: 30, tax: 3_000_009 },
    ]);
    expect(pb1Report.mock.calls[0][2]).toMatchObject({ from: "2026-11-01", to: "2026-11-10" });
    expect(table.sourceHref).toBe("/admin/m/kedai/pb1?from=2026-11-01&to=2026-11-10");
  });

  it("knows the length of February in a leap year", async () => {
    pb1Report.mockResolvedValue({ taxAmount: 2_900_000 });
    const table = await buildPb1Projection({} as never, scope, "kedai", "2028-02-11");
    expect(table.rows[2]).toMatchObject({ days: 29, tax: 8_410_000 });
  });

  it("has no rows on the first day of the month and does not read the report", async () => {
    pb1Report.mockClear();
    const table = await buildPb1Projection({} as never, scope, "kedai", "2026-12-01");
    expect(table.rows).toEqual([]);
    expect(table.estimate).toBeDefined();
    expect(pb1Report).not.toHaveBeenCalled();
  });
});
