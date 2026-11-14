import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
vi.mock("@/server/db/client", () => ({ getDb: () => ({}) }));
vi.mock("@/server/crm/db", () => ({ crmDb: (db: unknown) => db }));
const monthNumbers = vi.fn();
vi.mock("@/server/crm/month-summary", () => ({ monthNumbers: (...a: unknown[]) => monthNumbers(...a) }));
const { buildCrmMonthTable } = await import("@/server/agent/tools/crm-month");
const { factsFromTable, narration } = await import("@/server/agent/slots");

/* The CRM table (AGT-07): the four numbers of Ringkasan pelanggan, counts and rupiah only, figures through slots. */
describe("the CRM month table", () => {
  const now = new Date("2026-11-14T05:00:00Z");
  const figures = (n: number) => ({ newMembers: n, buyers: n * 10, returning: n * 4, memberRevenue: n * 100_000, pointsValue: 5_000 });
  const periods = { current: { from: new Date("2026-10-31T17:00:00Z"), to: now }, previous: { from: new Date("2026-09-30T17:00:00Z"), to: new Date("2026-10-14T05:00:00Z") } };

  it("has this month and the same days of last month, in Jakarta dates, scoped by the session's stores", async () => {
    monthNumbers.mockResolvedValue({ periods, current: figures(3), previous: figures(2) });
    const table = await buildCrmMonthTable({} as never, "m1", "kedai", ["s1"], now);
    expect(monthNumbers).toHaveBeenCalledWith({}, "m1", now, ["s1"]);
    expect(table.range).toEqual({ from: "2026-11-01", to: "2026-11-14" });
    expect(table.rows.map((r) => r.newMembers)).toEqual([3, 2]);
    expect(table.sourceHref).toBe("/admin/m/kedai/crm");
  });

  it("carries no name, phone number or email, and no points value", async () => {
    monthNumbers.mockResolvedValue({ periods, current: figures(3), previous: figures(2) });
    const table = await buildCrmMonthTable({} as never, "m1", "kedai", null, now);
    expect(table.columns.map((c) => c.key)).toEqual(["period", "newMembers", "buyers", "returning", "memberRevenue"]);
  });

  it("fills slots from the table and refuses a typed figure", async () => {
    monthNumbers.mockResolvedValue({ periods, current: figures(3), previous: figures(2) });
    const table = { ...(await buildCrmMonthTable({} as never, "m1", "kedai", null, now)), ref: "t1" };
    const facts = factsFromTable(table, "t1");
    expect(narration("Anggota baru {{fact:t1.rows.0.newMembers}}.", facts)).toBe("Anggota baru 3.");
    expect(() => narration("Anggota baru 3.", facts)).toThrow();
  });
});
