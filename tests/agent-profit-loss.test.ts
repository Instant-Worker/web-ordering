import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
vi.mock("@/server/db/client", () => ({ getDb: () => ({}) }));
const profitAndLoss = vi.fn();
vi.mock("@/server/pnl/report", () => ({ profitAndLoss: (...a: unknown[]) => profitAndLoss(...a) }));
const { buildProfitLossTable } = await import("@/server/agent/tools/profit-loss");
const { factsFromTable, narration } = await import("@/server/agent/slots");

/* AGT-02: the Laba rugi page's numbers as an agent table; food cost is empty, not zero, when no dish has a recipe. */
describe("the profit and loss table", () => {
  const filter = { from: "2026-11-01", to: "2026-11-15" } as never;
  const scope = { merchantId: "m", storeIds: null };
  const costs = { rent: 0, salaries: 0, utilities: 0, marketing: 0, other: 0 };
  const column = { storeId: null, name: "Semua", gross: 1_000_000, discounts: 100_000, refunds: 20_000, net: 880_000, foodCost: 300_000, grossProfit: 580_000, costs: { ...costs, rent: 200_000, salaries: 50_000 }, opex: 250_000, operatingProfit: 330_000, costedSales: 900_000, itemSales: 1_000_000, coverageBp: 9_000 };

  it("lists the page's lines in order, with costs negative and coverage as a percent", async () => {
    profitAndLoss.mockResolvedValue({ all: column, stores: [] });
    const table = await buildProfitLossTable({} as never, scope, "kedai", filter);
    const byKey = Object.fromEntries(table.rows.map((r) => [r.key, r]));
    expect(table.rows.map((r) => r.key).slice(0, 4)).toEqual(["gross", "discounts", "refunds", "net"]);
    expect(byKey.discounts.amount).toBe(-100_000);
    expect(byKey.foodCost.amount).toBe(-300_000);
    expect(byKey.cost_rent.amount).toBe(-200_000);
    expect(byKey.cost_salaries).toMatchObject({ label: "Gaji", amount: -50_000 });
    expect(byKey.cost_utilities).toBeUndefined();
    expect(byKey.operatingProfit.amount).toBe(330_000);
    expect(byKey.coverage.share).toBe(90);
    expect(table.sourceHref).toBe("/admin/m/kedai/profit?from=2026-11-01&to=2026-11-15");
  });

  it("leaves food cost and profits empty, and says so, when no dish has a recipe", async () => {
    profitAndLoss.mockResolvedValue({ all: { ...column, foodCost: 0, costedSales: 0, coverageBp: 0 }, stores: [] });
    const table = await buildProfitLossTable({} as never, scope, "kedai", filter);
    const byKey = Object.fromEntries(table.rows.map((r) => [r.key, r]));
    expect(byKey.foodCost.amount).toBeNull();
    expect(byKey.grossProfit.amount).toBeNull();
    expect(byKey.operatingProfit.amount).toBeNull();
    expect(byKey.net.amount).toBe(880_000);
    expect(table.title).toContain("belum ada resep");
    expect(() => factsFromTable({ ...table, ref: "t1" }, "t1")).not.toThrow();
  });

  it("reaches figures only through slots", async () => {
    profitAndLoss.mockResolvedValue({ all: column, stores: [] });
    const table = { ...(await buildProfitLossTable({} as never, scope, "kedai", filter)), ref: "t1" };
    const facts = factsFromTable(table, "t1");
    const at = table.rows.findIndex((r) => r.key === "operatingProfit");
    expect(narration(`Laba operasional {{fact:t1.rows.${at}.amount}}.`, facts)).toContain("Rp330.000");
    expect(() => narration("Laba operasional 330000.", facts)).toThrow();
  });

  it("is an empty table with no column to show", async () => {
    profitAndLoss.mockResolvedValue({ all: null, stores: [] });
    expect((await buildProfitLossTable({} as never, scope, "kedai", filter)).rows).toEqual([]);
  });
});
