import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
const { sentences, answerEvents } = await import("@/server/agent/stream");

describe("the agent stream", () => {
  it("splits at sentence ends and keeps the marks", () => {
    expect(sentences("Penjualan naik. Pantau besok! Siap?")).toEqual(["Penjualan naik.", "Pantau besok!", "Siap?"]);
    expect(sentences("Tanpa tanda akhir")).toEqual(["Tanpa tanda akhir"]);
    expect(sentences("")).toEqual([]);
  });

  it("orders tables, then text, then done, and ends with the usage", () => {
    const events = answerEvents({ persona: "keuangan", text: "Satu. Dua.", tables: [{ id: "a" } as never], usage: { inputTokens: 3, outputTokens: 4 } });
    expect(events.map((e) => e.type)).toEqual(["table", "text", "text", "done"]);
    expect(events.at(-1)).toEqual({ type: "done", persona: "keuangan", usage: { inputTokens: 3, outputTokens: 4 } });
  });
});
