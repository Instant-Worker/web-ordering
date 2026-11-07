import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { evaluateSentence, parseSentences, redactError, summarize } from "@/server/ai/order-eval";
import type { Catalog } from "@/server/counter/catalog";
import type { Interpretation } from "@/server/robot/reading";

const catalog = {
  dishes: new Map([
    ["d1", { name: "Kopi Susu" }],
    ["d2", { name: "Less sugar" }],
  ]),
  options: new Map([["o1", { childDishId: "d2" }]]),
} as unknown as Catalog;

const run = (reading: Interpretation | Error, ticks = [0, 40]) => {
  const clock = () => ticks.shift() ?? 0;
  return evaluateSentence("kopi susu 2 less sugar", async () => {
    if (reading instanceof Error) throw reading;
    return { reading, language: "id" };
  }, catalog, ["sk-ant-secret-key"], clock);
};

describe("wa-order-eval output", () => {
  it("names dishes and options from their ids and keeps usage and latency", async () => {
    const record = await run({ kind: "order", mode: "add", lines: [{ dishId: "d1", qty: 2, note: null, options: [{ optionId: "o1", qty: 1, options: [] }] }], usage: { input: 800, output: 40 } });
    expect(record).toMatchObject({ intent: "add_to_order", language: "id", status: "ok", latencyMs: 40, usage: { input: 800, output: 40 } });
    expect(record.lines).toEqual([{ dish: "Kopi Susu", qty: 2, options: [{ name: "Less sugar", qty: 1 }], note: null }]);
  });

  it("shows the items that were not placed, so a partial order is never read as a whole one", async () => {
    const partial = await run({ kind: "order", mode: "replace", lines: [{ dishId: "d1", qty: 1, note: null, options: [] }], unmatched: ["pain au chocolat"] });
    expect(partial).toMatchObject({ status: "ok", unmatched: ["pain au chocolat"] });
    expect(await run({ kind: "unclear", unmatched: ["teh tarik"] })).toMatchObject({ status: "unclear", unmatched: ["teh tarik"] });
    expect(await run({ kind: "unclear" })).not.toHaveProperty("unmatched");
  });

  it("marks unclear and intent readings", async () => {
    expect((await run({ kind: "unclear" })).status).toBe("unclear");
    expect(await run({ kind: "intent", intent: "greeting" })).toMatchObject({ intent: "greeting", status: "ok", lines: [] });
  });

  it("reduces a failed call to a redacted line", async () => {
    const record = await run(new Error("401 sk-ant-secret-key at https://user:pw@proxy.internal/v1"));
    expect(record.status).toBe("failed");
    expect(record.error).not.toMatch(/secret-key|proxy\.internal|pw@/);
    expect(redactError("x", [])).toBe("unknown error");
  });

  it("summarizes count, mean and p95 latency, and tokens", () => {
    const rows = [10, 20, 30, 40].map((latencyMs) => ({ latencyMs, status: "ok", usage: { input: 10, output: 1 } }));
    expect(summarize(rows as never)).toMatchObject({ count: 4, ok: 4, avgLatencyMs: 25, p95LatencyMs: 40, tokens: { input: 40, output: 4 } });
  });

  it("names the dishes of a removal and keeps what was not placed", async () => {
    expect(await run({ kind: "remove", dishIds: ["d1"], unmatched: ["boba"] })).toMatchObject({ intent: "remove_from_order", status: "ok", lines: [], removed: ["Kopi Susu"], unmatched: ["boba"] });
  });

  it("has the removal sentences for the next evaluation run, which is not run here", () => {
    expect(parseSentences(readFileSync("docs/qa/2026-11-07-hapus-item/kalimat-hapus.txt", "utf8")).length).toBeGreaterThanOrEqual(10);
  });

  it("reads sentences from lines or a JSON array", () => {
    expect(parseSentences("a\n\n b \n")).toEqual(["a", "b"]);
    expect(parseSentences('["a", " b "]')).toEqual(["a", "b"]);
    expect(() => parseSentences("[1]")).toThrow();
  });
});
