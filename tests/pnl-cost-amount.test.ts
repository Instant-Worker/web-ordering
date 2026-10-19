import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
const { parseCostAmount } = await import("@/server/pnl/costs");

// #497: the limit message names the limit.
describe("parseCostAmount", () => {
  it("names the largest amount when one is over it", () => {
    expect(parseCostAmount("100000000000")).toEqual({ ok: true, value: 100_000_000_000 });
    expect(parseCostAmount("100000000001")).toEqual({ ok: false, error: "Jumlah paling besar Rp100.000.000.000." });
  });
});
