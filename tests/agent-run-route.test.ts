import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
const charge = vi.fn();
const refund = vi.fn();
const rate = vi.fn();
const runAgent = vi.fn();
vi.mock("@/server/agent/quota", () => ({ chargeAgentQuestion: (...a: unknown[]) => charge(...a), refundAgentQuestion: (...a: unknown[]) => refund(...a) }));
vi.mock("@/server/limits", () => ({ consumeRate: (...a: unknown[]) => rate(...a) }));
vi.mock("@/server/agent/run", () => ({ runAgent: (...a: unknown[]) => runAgent(...a) }));
const recent = vi.fn();
const remember = vi.fn();
vi.mock("@/server/agent/memory", () => ({ recentTurns: (...a: unknown[]) => recent(...a), rememberTurn: (...a: unknown[]) => remember(...a) }));
vi.mock("@/server/agent/access", () => ({ agentEnabled: () => true }));
let held = new Set(["report.read"]);
vi.mock("@/app/admin/(app)/m/[merchant]/_reports/access", () => ({
  requireReportAccess: async () => ({ db: {}, scope: { storeIds: null }, access: { merchantId: "m1", membershipId: "u1", permissions: held } }),
}));

const { POST } = await import("@/app/admin/(app)/m/[merchant]/agent/run/route");
const ask = (extra: object = {}) => POST(new Request("http://x/agent/run", { method: "POST", body: JSON.stringify({ persona: "keuangan", question: "penjualan?", ...extra }) }) as never, { params: Promise.resolve({ merchant: "a" }) });

/* The refusals and the refund of the agent route (AGT-00 unit 6): who is charged, and when a unit is given back. */
describe("POST agent/run", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    held = new Set(["report.read"]);
    charge.mockResolvedValue("2026-11-01");
    refund.mockResolvedValue(undefined);
    recent.mockResolvedValue([{ role: "user", content: "kemarin?" }]);
    remember.mockResolvedValue(undefined);
    rate.mockResolvedValue(true);
    runAgent.mockResolvedValue({ text: "ok", tables: [], usage: {} });
  });

  it("refuses the CRM persona to staff without crm.read before charging anything, and lets staff with it through", async () => {
    const res = await ask({ persona: "crm" });
    expect(res.status).toBe(403);
    expect(charge).not.toHaveBeenCalled();
    held = new Set(["report.read", "crm.read"]);
    expect((await ask({ persona: "crm" })).status).toBe(200);
    expect(charge).toHaveBeenCalledWith({}, "m1", "crm");
  });

  it("routes an 'auto' question to a persona the member may ask, and charges that persona", async () => {
    const res = await ask({ persona: "auto", question: "Pembayaran QRIS hari ini" });
    expect(res.status).toBe(200);
    expect(charge).toHaveBeenCalledWith({}, "m1", "kasir");
    expect(runAgent.mock.calls[0][0].persona).toBe("kasir");
    // Without crm.read the router never picks CRM; the question goes to Owner instead.
    charge.mockClear();
    await ask({ persona: "auto", question: "Berapa anggota baru?" });
    expect(charge).toHaveBeenCalledWith({}, "m1", "owner");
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

  it("hands the history to the run, remembers the turn with the scrubbed words, and does not send them to the client", async () => {
    runAgent.mockResolvedValue({ persona: "keuangan", text: "Omzet Rp1.000.", tables: [], usage: {}, remember: "Omzet [angka]." });
    const res = await ask();
    expect(runAgent.mock.calls[0][0].history).toEqual([{ role: "user", content: "kemarin?" }]);
    expect(remember).toHaveBeenCalledWith({}, expect.objectContaining({ merchantId: "m1", membershipId: "u1", persona: "keuangan", question: "penjualan?", answer: "Omzet [angka]." }));
    expect(await res.json()).not.toHaveProperty("remember");
  });

  it("still answers when reading the history fails", async () => {
    recent.mockRejectedValue(new Error("no table"));
    expect((await ask()).status).toBe(200);
    expect(runAgent.mock.calls[0][0].history).toEqual([]);
    expect(refund).not.toHaveBeenCalled();
  });

  it("still answers when remembering fails", async () => {
    remember.mockRejectedValue(new Error("db"));
    expect((await ask()).status).toBe(200);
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
