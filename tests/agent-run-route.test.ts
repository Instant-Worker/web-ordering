import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
const charge = vi.fn();
const refund = vi.fn();
const rate = vi.fn();
const runAgent = vi.fn();
vi.mock("@/server/agent/quota", () => ({ chargeAgentQuestion: (...a: unknown[]) => charge(...a), refundAgentQuestion: (...a: unknown[]) => refund(...a) }));
vi.mock("@/server/limits", () => ({ consumeRate: (...a: unknown[]) => rate(...a) }));
vi.mock("@/server/agent/run", () => ({ runAgent: (...a: unknown[]) => runAgent(...a) }));
vi.mock("@/server/agent/access", () => ({ agentEnabled: () => true }));
vi.mock("@/app/admin/(app)/m/[merchant]/_reports/access", () => ({
  requireReportAccess: async () => ({ db: {}, scope: { storeIds: null }, access: { merchantId: "m1", membershipId: "u1" } }),
}));

const { POST } = await import("@/app/admin/(app)/m/[merchant]/agent/run/route");
const ask = (extra: object = {}) => POST(new Request("http://x/agent/run", { method: "POST", body: JSON.stringify({ persona: "keuangan", question: "penjualan?", ...extra }) }) as never, { params: Promise.resolve({ merchant: "a" }) });

/* The refusals and the refund of the agent route (AGT-00 unit 6): who is charged, and when a unit is given back. */
describe("POST agent/run", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    charge.mockResolvedValue("2026-11-01");
    refund.mockResolvedValue(undefined);
    rate.mockResolvedValue(true);
    runAgent.mockResolvedValue({ text: "ok", tables: [], usage: {} });
  });

  it("answers 429 with the monthly pool empty and does not touch the daily cap", async () => {
    charge.mockResolvedValue(null);
    const res = await ask();
    expect(res.status).toBe(429);
    expect(rate).not.toHaveBeenCalled();
    expect(runAgent).not.toHaveBeenCalled();
  });

  it("gives the monthly unit back when the daily cap refuses", async () => {
    rate.mockResolvedValue(false);
    expect((await ask()).status).toBe(429);
    expect(refund).toHaveBeenCalledWith({}, "m1", "keuangan", "2026-11-01");
    expect(runAgent).not.toHaveBeenCalled();
  });

  it("gives the unit back when the model call fails", async () => {
    runAgent.mockRejectedValue(new Error("boom"));
    await expect(ask()).rejects.toThrow("boom");
    expect(refund).toHaveBeenCalledOnce();
  });

  it("keeps the charge for an answer", async () => {
    expect((await ask()).status).toBe(200);
    expect(refund).not.toHaveBeenCalled();
  });
  it("gives the unit back when the daily check itself throws", async () => {
    rate.mockRejectedValue(new Error("db down"));
    await expect(ask()).rejects.toThrow("db down");
    expect(refund).toHaveBeenCalledOnce();
  });

  it("streams tables, then the sentences, then done, as one JSON object a line", async () => {
    runAgent.mockResolvedValue({ persona: "keuangan", text: "Penjualan naik. Pantau besok.", tables: [{ id: "t" }], usage: { inputTokens: 1, outputTokens: 2 } });
    const res = await ask({ stream: true });
    expect(res.headers.get("content-type")).toContain("application/x-ndjson");
    const events = (await res.text()).trim().split("\n").map((l) => JSON.parse(l));
    expect(events.map((e) => e.type)).toEqual(["status", "table", "text", "text", "done"]);
    expect(events[2].text).toBe("Penjualan naik.");
    expect(refund).not.toHaveBeenCalled();
  });

  it("tells a failed model inside the stream and gives the unit back", async () => {
    runAgent.mockRejectedValue(new Error("boom"));
    const events = (await (await ask({ stream: true })).text()).trim().split("\n").map((l) => JSON.parse(l));
    expect(events.at(-1)).toMatchObject({ type: "error" });
    expect(refund).toHaveBeenCalledOnce();
  });
});
