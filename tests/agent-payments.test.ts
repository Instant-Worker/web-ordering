import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
vi.mock("@/server/db/client", () => ({ getDb: () => ({}) }));
const salesReport = vi.fn();
vi.mock("@/server/reports/sales", () => ({ salesReport: (...a: unknown[]) => salesReport(...a) }));
const { buildPaymentsTable } = await import("@/server/agent/tools/payments");
const { factsFromTable, narration } = await import("@/server/agent/slots");

/* The Kasir table (AGT-08): payments per method from the sales report, with figures reachable only through slots. */
describe("the payments-by-method table", () => {
  const payments = [
    { method: "cash", name: "Tunai", count: 20, amount: 900_000, refunded: 50_000 },
    { method: "qris", name: "QRIS", count: 40, amount: 2_100_000, refunded: 0 },
  ];
  const filter = { from: "2026-11-14", to: "2026-11-14" } as never;
  const scope = { merchantId: "m", storeIds: null };

  it("lists the biggest method first, totals the columns, and links to Laporan", async () => {
    salesReport.mockResolvedValue({ payments });
    const table = await buildPaymentsTable({} as never, scope, "kedai", filter, new Date("2026-11-14T00:00:00Z"));
    expect(table.id).toBe("payments:2026-11-14:2026-11-14");
    expect(table.rows.map((r) => r.method)).toEqual(["QRIS", "Tunai"]);
    expect(table.totals).toMatchObject({ count: 60, amount: 3_000_000, refunded: 50_000 });
    expect(table.sourceHref).toBe("/admin/m/kedai/sales?from=2026-11-14&to=2026-11-14");
  });

  it("fills slots from the table and refuses a typed figure", async () => {
    salesReport.mockResolvedValue({ payments });
    const table = { ...(await buildPaymentsTable({} as never, scope, "kedai", filter)), ref: "t1" };
    const facts = factsFromTable(table, "t1");
    expect(narration("QRIS {{fact:t1.rows.0.amount}}.", facts)).toBe("QRIS Rp2.100.000.");
    expect(() => narration("QRIS 2100000.", facts)).toThrow();
  });

  it("is empty, not invented, with no payments", async () => {
    salesReport.mockResolvedValue({ payments: [] });
    const table = await buildPaymentsTable({} as never, scope, "kedai", filter);
    expect(table.rows).toEqual([]);
    expect(table.totals).toMatchObject({ amount: 0 });
  });
});
