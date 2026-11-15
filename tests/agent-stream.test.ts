import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
const { sentences, answerEvents, ndjson } = await import("@/server/agent/stream");

describe("the agent stream", () => {
  it("tells the persona in the first event when it is given, so 'Otomatis' shows who answers", async () => {
    const text = await ndjson(async () => ({ persona: "kasir", text: "Satu.", tables: [], usage: {} }) as never, async () => ({ type: "error", error: "x" }), 0, "kasir").text();
    expect(JSON.parse(text.split("\n")[0])).toEqual({ type: "status", state: "thinking", persona: "kasir" });
  });

  it("splits at sentence ends and keeps the marks", () => {
    expect(sentences("Penjualan naik. Pantau besok! Siap?")).toEqual(["Penjualan naik.", "Pantau besok!", "Siap?"]);
    expect(sentences("Tanpa tanda akhir")).toEqual(["Tanpa tanda akhir"]);
    expect(sentences("")).toEqual([]);
  });

  it("never cuts inside a filled figure: the dots of Rp12.500.000 and 1.250 stay in one piece", () => {
    expect(sentences("Omzet Rp12.500.000. Besok pantau.")).toEqual(["Omzet Rp12.500.000.", "Besok pantau."]);
    expect(sentences("Saya ambil data dulu.Periode 2026-11-09 sampai 2026-11-15.")).toEqual(["Saya ambil data dulu.", "Periode 2026-11-09 sampai 2026-11-15."]);
    expect(sentences("Ada 1.250 pesanan dari 7 hari.")).toEqual(["Ada 1.250 pesanan dari 7 hari."]);
    expect(sentences("Satu.\n\nDua.")).toEqual(["Satu.", "Dua."]);
  });

  it("orders tables, then text, then done, and ends with the usage", () => {
    const events = answerEvents({ persona: "keuangan", text: "Satu. Dua.", tables: [{ id: "a" } as never], usage: { inputTokens: 3, outputTokens: 4 }, remember: "" });
    expect(events.map((e) => e.type)).toEqual(["table", "text", "text", "done"]);
    expect(events.at(-1)).toEqual({ type: "done", persona: "keuangan", usage: { inputTokens: 3, outputTokens: 4 } });
  });
});

describe("the stream when the viewer leaves", () => {
  it("does not call it a failure: the answer was made, so nothing is given back", async () => {
    const { ndjson } = await import("@/server/agent/stream");
    const onFail = vi.fn(async () => ({ type: "error" as const, error: "x" }));
    const res = ndjson(async () => ({ persona: "keuangan", text: "Satu. Dua. Tiga.", tables: [], usage: {} }) as never, onFail, 5);
    const reader = res.body!.getReader();
    await reader.read();
    await reader.cancel();
    await new Promise((r) => setTimeout(r, 40));
    expect(onFail).not.toHaveBeenCalled();
  });

  it("calls onFail once when the model did not answer", async () => {
    const { ndjson } = await import("@/server/agent/stream");
    const onFail = vi.fn(async () => ({ type: "error" as const, error: "x" }));
    const text = await ndjson(async () => Promise.reject(new Error("boom")), onFail).text();
    expect(onFail).toHaveBeenCalledOnce();
    expect(text).toContain('"type":"error"');
  });
});
