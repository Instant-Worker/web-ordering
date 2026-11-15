import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
vi.mock("@/server/db/client", () => ({ getDb: () => ({}) }));
const salesReport = vi.fn();
vi.mock("@/server/reports/sales", () => ({ salesReport: (...a: unknown[]) => salesReport(...a) }));
const { buildFinanceSummary } = await import("@/server/agent/tools/finance-summary");
const { factsFromTable, narration } = await import("@/server/agent/slots");

/* AGT-02: how net sales is built, with no cost of goods, so the table must say so and never hold a profit. */
describe("the finance summary table", () => {
  const summary = { gross: 1_000_000, discounts: 100_000, charges: 110_000, rounding: 0, net: 1_010_000, refunds: 20_000, paid: 1_010_000 };
  const filter = { from: "2026-11-14", to: "2026-11-14" } as never;
  const scope = { merchantId: "m", storeIds: null };

  it("shows discounts and refunds as negative, ends at net sales, and says HPP is not included", async () => {
    salesReport.mockResolvedValue({ summary });
    const table = await buildFinanceSummary({} as never, scope, "kedai", filter);
    expect(table.title).toContain("belum termasuk biaya bahan");
    expect(table.rows.map((r) => [r.key, r.amount])).toEqual([
      ["gross", 1_000_000],
      ["discounts", -100_000],
      ["charges", 110_000],
      ["rounding", 0],
      ["net", 1_010_000],
      ["refunds", -20_000],
      ["paid", 1_010_000],
    ]);
    expect(JSON.stringify(table)).not.toMatch(/laba|profit|margin/i);
    expect(table.sourceHref).toBe("/admin/m/kedai/sales?from=2026-11-14&to=2026-11-14");
  });

  it("reaches figures only through slots", async () => {
    salesReport.mockResolvedValue({ summary });
    const table = { ...(await buildFinanceSummary({} as never, scope, "kedai", filter)), ref: "t1" };
    const facts = factsFromTable(table, "t1");
    expect(narration("Penjualan bersih {{fact:t1.rows.4.amount}}.", facts)).toBe("Penjualan bersih Rp1.010.000.");
    expect(() => narration("Penjualan bersih 1010000.", facts)).toThrow();
  });
});
