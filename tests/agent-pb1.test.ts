import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
vi.mock("@/server/db/client", () => ({ getDb: () => ({}) }));
const pb1Report = vi.fn();
vi.mock("@/server/reports/pb1", () => ({ pb1Report: (...a: unknown[]) => pb1Report(...a) }));
const { buildPb1Table } = await import("@/server/agent/tools/pb1");
const { factsFromTable, narration } = await import("@/server/agent/slots");

/* The Pajak table (AGT-03): the PB1 report as a ReportTable, with its figures reachable only through slots. */
describe("the PB1 recap table", () => {
  const report = {
    lines: [
      { storeId: "s1", storeName: "Tebet", code: "pb1", name: "PB1", base: "after_discount", rate: "10", isInclusive: false, orders: 12, baseAmount: 1_200_000, taxAmount: 120_000 },
      { storeId: "s2", storeName: "Bintaro", code: "pb1", name: "PB1", base: "subtotal", rate: "7.5", isInclusive: true, orders: 3, baseAmount: 200_000, taxAmount: 15_000 },
    ],
    soldOrders: 20,
    taxedOrders: 15,
    baseAmount: 1_400_000,
    taxAmount: 135_000,
    activeTaxRules: 1,
  };
  const filter = { from: "2026-11-01", to: "2026-11-14" } as never;

  it("has one row per store and rule, the report's own totals, and a link to Laporan PB1", async () => {
    pb1Report.mockResolvedValue(report);
    const table = await buildPb1Table({} as never, { merchantId: "m", storeIds: null }, "kedai", filter, new Date("2026-11-14T00:00:00Z"));
    expect(table.id).toBe("pb1:2026-11-01:2026-11-14");
    expect(table.rows).toHaveLength(2);
    expect(table.rows[0]).toMatchObject({ store: "Tebet", rule: "PB1 (10%)", orders: 12, base: 1_200_000, tax: 120_000 });
    expect(table.totals).toMatchObject({ orders: 15, base: 1_400_000, tax: 135_000 });
    expect(table.sourceHref).toBe("/admin/m/kedai/pb1?from=2026-11-01&to=2026-11-14");
  });

  it("fills slots from the table and refuses a figure the model typed", async () => {
    pb1Report.mockResolvedValue(report);
    const table = { ...(await buildPb1Table({} as never, { merchantId: "m", storeIds: null }, "kedai", filter)), ref: "t1" };
    const facts = factsFromTable(table, "t1");
    expect(narration("PB1 tercatat {{fact:t1.totals.tax}}.", facts)).toBe("PB1 tercatat Rp135.000.");
    expect(() => narration("PB1 tercatat 135000.", facts)).toThrow();
    // The name PB1 is not a figure; PB10 or PB1 followed by a number still is.
    expect(() => narration("Rekap PB1 naik 10 persen.", facts)).toThrow();
    expect(() => narration("PB10 tercatat.", facts)).toThrow();
  });

  it("is empty, not invented, when no tax is stored", async () => {
    pb1Report.mockResolvedValue({ ...report, lines: [], taxedOrders: 0, baseAmount: 0, taxAmount: 0, activeTaxRules: 0 });
    const table = await buildPb1Table({} as never, { merchantId: "m", storeIds: null }, "kedai", filter);
    expect(table.rows).toEqual([]);
    expect(table.totals).toMatchObject({ tax: 0 });
  });
});
