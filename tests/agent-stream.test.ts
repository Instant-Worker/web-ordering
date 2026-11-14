import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
const { sentences, answerEvents } = await import("@/server/agent/stream");

describe("the agent stream", () => {
  it("splits at sentence ends and keeps the marks", () => {
    expect(sentences("Penjualan naik. Pantau besok! Siap?")).toEqual(["Penjualan naik.", "Pantau besok!", "Siap?"]);
    expect(sentences("Tanpa tanda akhir")).toEqual(["Tanpa tanda akhir"]);
    expect(sentences("")).toEqual([]);
  });

  it("never cuts inside a filled figure: the dots of Rp12.500.000 and 1.250 stay in one piece", () => {
    expect(sentences("Omzet Rp12.500.000. Besok pantau.")).toEqual(["Omzet Rp12.500.000.", "Besok pantau."]);
    expect(sentences("Ada 1.250 pesanan dari 7 hari.")).toEqual(["Ada 1.250 pesanan dari 7 hari."]);
    expect(sentences("Satu.\n\nDua.")).toEqual(["Satu.", "Dua."]);
  });

  it("orders tables, then text, then done, and ends with the usage", () => {
    const events = answerEvents({ persona: "keuangan", text: "Satu. Dua.", tables: [{ id: "a" } as never], usage: { inputTokens: 3, outputTokens: 4 } });
    expect(events.map((e) => e.type)).toEqual(["table", "text", "text", "done"]);
    expect(events.at(-1)).toEqual({ type: "done", persona: "keuangan", usage: { inputTokens: 3, outputTokens: 4 } });
  });
});
