import http from "node:http";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

const salesReport = vi.fn();
vi.mock("@/server/db/client", () => ({ getDb: () => ({}) }));
vi.mock("@/server/reports/sales", () => ({ salesReport: (...args: unknown[]) => salesReport(...args) }));
vi.mock("@/server/reports/scope", async (original) => ({ ...(await original<typeof import("@/server/reports/scope")>()), listReportStores: async () => [] }));

import { AgentUnavailable, agentModel } from "@/server/agent/model";
import { FALLBACK_TEXT, runAgent } from "@/server/agent/run";

const CONTEXT = { merchantId: "11111111-1111-4111-8111-111111111111", merchantSlug: "a", storeIds: null, membershipId: "33333333-3333-4333-8333-333333333333" };

describe("the agent run", () => {
  it("drops the model's text when a slot has no table behind it, after one correction", async () => {
    let calls = 0;
    const answer = await runAgent({
      persona: "keuangan",
      question: "penjualan minggu ini",
      context: CONTEXT,
      ask: async () => {
        calls += 1;
        return { text: "Penjualan bersih {{fact:t1.totals.net}}.", usage: { inputTokens: 10, outputTokens: 5 } };
      },
    });
    expect(calls).toBe(2);
    expect(answer.text).toBe(FALLBACK_TEXT);
    expect(answer.usage).toEqual({ inputTokens: 20, outputTokens: 10 });
  });

  it("gives one correction for a number the model typed, then accepts the clean text", async () => {
    const replies = ["Penjualan naik 12 persen.", "Belum ada data."];
    const answer = await runAgent({ persona: "keuangan", question: "x", context: CONTEXT, ask: async () => ({ text: replies.shift()!, usage: {} }) });
    expect(answer.text).toBe("Belum ada data.");
  });
});

describe("the agent through Mastra and the Anthropic protocol", () => {
  let server: http.Server;
  let port = 0;
  const seen: { url?: string; key?: string | string[]; body: string }[] = [];
  let turn = 0;
  const saved = { key: process.env.ANTHROPIC_API_KEY, base: process.env.AI_ANTHROPIC_BASE_URL };

  beforeAll(async () => {
    server = http.createServer((req, res) => {
      let body = "";
      req.on("data", (chunk) => (body += chunk));
      req.on("end", () => {
        seen.push({ url: req.url, key: req.headers["x-api-key"], body });
        const first = turn++ === 0;
        res.setHeader("content-type", "application/json");
        res.end(
          JSON.stringify({
            id: "msg_1",
            type: "message",
            role: "assistant",
            model: "claude-haiku-5-5",
            content: first
              ? [{ type: "tool_use", id: "tu_1", name: "reports_sales", input: { from: "2026-11-01", to: "2026-11-02", merchantId: "99999999-9999-4999-8999-999999999999" } }]
              : [{ type: "text", text: "Penjualan bersih {{fact:t1.totals.net}} dari {{fact:t1.totals.orders}} pesanan." }],
            stop_reason: first ? "tool_use" : "end_turn",
            stop_sequence: null,
            usage: { input_tokens: 7, output_tokens: 3 },
          }),
        );
      });
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    port = (server.address() as { port: number }).port;
    process.env.ANTHROPIC_API_KEY = "test-key";
    process.env.AI_ANTHROPIC_BASE_URL = `http://127.0.0.1:${port}`;
  });
  afterAll(() => {
    server.close();
    if (saved.key === undefined) delete process.env.ANTHROPIC_API_KEY;
    else process.env.ANTHROPIC_API_KEY = saved.key;
    if (saved.base === undefined) delete process.env.AI_ANTHROPIC_BASE_URL;
    else process.env.AI_ANTHROPIC_BASE_URL = saved.base;
  });

  it("calls the tool with the session's merchant, ignores a merchant the model names, and fills the slots", async () => {
    salesReport.mockClear();
    salesReport.mockResolvedValue({ daily: [{ date: "2026-11-02", orders: 2, net: 300_000 }, { date: "2026-11-01", orders: 3, net: 950_000 }], summary: { orders: 5, net: 1_250_000 } });
    const answer = await runAgent({ persona: "keuangan", question: "penjualan 1 sampai 2 November", context: CONTEXT });
    expect(answer.text).toBe("Penjualan bersih Rp1.250.000 dari 5 pesanan.");
    expect(answer.tables).toHaveLength(1);
    expect(answer.tables[0]).toMatchObject({ ref: "t1", id: "sales:2026-11-01:2026-11-02" });
    expect(answer.tables[0].rows.map((r) => r.date)).toEqual(["2026-11-01", "2026-11-02"]);
    expect(salesReport.mock.calls.map((call) => (call[1] as { merchantId: string }).merchantId)).toEqual([CONTEXT.merchantId]);
    expect(seen.every((s) => s.url === "/v1/messages" && s.key === "test-key")).toBe(true);
    expect(answer.usage).toEqual({ inputTokens: 14, outputTokens: 6 });
  });

  it("needs the key the other AI features use, and says so", () => {
    expect(() => agentModel({})).toThrow(AgentUnavailable);
  });
});
