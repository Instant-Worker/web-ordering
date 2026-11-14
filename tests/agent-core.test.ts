import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

const salesReport = vi.fn();
vi.mock("@/server/db/client", () => ({ getDb: () => ({}) }));
vi.mock("@/server/reports/sales", () => ({ salesReport: (...args: unknown[]) => salesReport(...args) }));
vi.mock("@/server/reports/scope", async (original) => ({ ...(await original<typeof import("@/server/reports/scope")>()), listReportStores: async () => [] }));

import { agentOverride } from "@/server/agent/access";
import { agentRequestContext, readAgentContext } from "@/server/agent/context";
import { tableCsvLines } from "@/server/agent/csv";
import { reportTable } from "@/server/agent/report-table";
import { factsFromTable, fillSlots, hasLooseNumber, narration, SlotError } from "@/server/agent/slots";
import { forbiddenInputKeys, defineAgentTool } from "@/server/agent/tool";
import { agentTools } from "@/server/agent/tools";
import { z } from "zod";

const A = { merchantId: "11111111-1111-4111-8111-111111111111", merchantSlug: "a", storeIds: null, membershipId: "33333333-3333-4333-8333-333333333333" };
const B = { ...A, merchantId: "22222222-2222-4222-8222-222222222222", merchantSlug: "b" };

const table = () =>
  reportTable({
    id: "t",
    title: "Penjualan per hari",
    generatedAt: "2026-11-13T00:00:00.000Z",
    range: { from: "2026-11-01", to: "2026-11-02" },
    columns: [
      { key: "date", label: "Tanggal", type: "date" },
      { key: "orders", label: "Pesanan", type: "integer" },
      { key: "net", label: "Penjualan bersih", type: "rupiah" },
    ],
    rows: [{ date: "2026-11-01", orders: 3, net: 1_250_000 }],
    totals: { date: "Total", orders: 3, net: 1_250_000 },
    sourceHref: "/admin/m/a/sales",
  });

describe("agent tools never take the tenant from the model", () => {
  it("none of the registered tools names a merchant, store or person in its input", () => {
    for (const [name, tool] of Object.entries(agentTools)) expect(forbiddenInputKeys(tool.inputSchema as z.ZodType), name).toEqual([]);
  });

  it("refuses to define a tool whose input names one, also when nested", () => {
    const make = (inputSchema: z.ZodType) => () => defineAgentTool({ id: "x", description: "x", inputSchema, outputSchema: z.object({}), run: async () => ({}) });
    expect(make(z.object({ merchantId: z.string() }))).toThrow(/merchantId/);
    expect(make(z.object({ filter: z.object({ store_id: z.string() }) }))).toThrow(/store_id/);
    expect(make(z.object({ list: z.array(z.object({ actorId: z.string() })) }))).toThrow(/actorId/);
    expect(make(z.object({ from: z.string() }))).not.toThrow();
  });

  it("fails closed without a session context", () => {
    expect(() => readAgentContext(undefined)).toThrow();
    expect(() => readAgentContext({ get: () => undefined })).toThrow();
    // A missing storeIds key is not "every store": only an explicit null is.
    const keys: Record<string, unknown> = { merchantId: A.merchantId, merchantSlug: "a", membershipId: A.membershipId };
    expect(() => readAgentContext({ get: (key) => keys[key] })).toThrow();
    expect(readAgentContext({ get: (key) => ({ ...keys, storeIds: null })[key] }).storeIds).toBeNull();
  });

  it("reads the merchant from the context, so a merchant named in the input is ignored", async () => {
    salesReport.mockResolvedValue({ daily: [], summary: { orders: 0, net: 0 } });
    const run = (agentTools.reports_sales as unknown as { execute: (i: unknown, c: unknown) => Promise<unknown> }).execute;
    await run({ from: "2026-11-01", to: "2026-11-02", merchantId: B.merchantId }, { requestContext: agentRequestContext(A) });
    await run({ from: "2026-11-01", to: "2026-11-02" }, { requestContext: agentRequestContext(B) });
    expect(salesReport.mock.calls.map((call) => (call[1] as { merchantId: string }).merchantId)).toEqual([A.merchantId, B.merchantId]);
  });

  it("keeps a manager of one store out of the all-stores daily summary", async () => {
    const run = (agentTools.facts_daily as unknown as { execute: (i: unknown, c: unknown) => Promise<unknown> }).execute;
    const one = { ...A, storeIds: ["44444444-4444-4444-8444-444444444444"] };
    await expect(run({}, { requestContext: agentRequestContext(one) })).rejects.toThrow(/semua toko/);
  });
});

describe("report tables keep rupiah whole", () => {
  it("refuses a fraction in a rupiah or count column", () => {
    const bad = { ...table(), rows: [{ date: "2026-11-01", orders: 3, net: 10.5 }] };
    expect(() => reportTable(bad)).toThrow(/whole number/);
    expect(() => reportTable({ ...table(), totals: { date: "Total", orders: 2.5, net: 1 } })).toThrow(/whole number/);
  });
});

describe("the model's words hold slots, never figures", () => {
  const facts = factsFromTable(table());
  it("fills a slot through formatRupiah", () => {
    expect(fillSlots("Penjualan {{fact:totals.net}} dari {{fact:totals.orders}} pesanan.", facts)).toBe("Penjualan Rp1.250.000 dari 3 pesanan.");
  });
  it("refuses a digit outside a slot, whatever the number", () => {
    expect(hasLooseNumber("Penjualan naik 12 persen")).toBe(true);
    expect(hasLooseNumber("Penjualan {{fact:totals.net}}")).toBe(false);
    expect(() => narration("Total Rp1.250.000", facts)).toThrow(SlotError);
  });
  it("shows counts as plain numbers and the range as facts, so a period needs no loose digit", () => {
    const many = { ...table(), totals: { date: "Total", orders: 1250, net: 1 } };
    expect(fillSlots("{{fact:totals.orders}} pesanan", factsFromTable(many))).toBe("1.250 pesanan");
    expect(fillSlots("{{fact:t1.range.days}} hari, {{fact:t1.range.from}} sampai {{fact:t1.range.to}}", factsFromTable(table(), "t1"))).toBe("2 hari, 2026-11-01 sampai 2026-11-02");
    expect(hasLooseNumber("{{fact:t1.range.days}} hari terakhir")).toBe(false);
  });
  it("refuses a slot the table does not have", () => {
    expect(() => fillSlots("{{fact:totals.profit}}", facts)).toThrow(SlotError);
  });
});

describe("the CSV and the switch", () => {
  it("writes labels, rows and the total, with rupiah as plain integers", () => {
    expect([...tableCsvLines(table())]).toEqual(["Tanggal,Pesanan,Penjualan bersih\r\n", "2026-11-01,3,1250000\r\n", "Total,3,1250000\r\n"]);
  });
  it("the environment list switches the agent on for named merchants only", () => {
    expect(agentOverride("nostro", {})).toBe(false);
    expect(agentOverride("nostro", { AGENT_MERCHANT_SLUGS: "a, nostro" })).toBe(true);
    expect(agentOverride("other", { AGENT_MERCHANT_SLUGS: "a, nostro" })).toBe(false);
    expect(agentOverride("other", { AGENT_MERCHANT_SLUGS: "*" })).toBe(true);
  });
});
