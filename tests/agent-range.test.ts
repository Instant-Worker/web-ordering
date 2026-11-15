import { describe, expect, it } from "vitest";
import { agentFilter } from "@/server/agent/tools/range";

/* One call, one range: the model sends "days" (it does not know today's date), so there is no second call and no empty first table. */
describe("agentFilter", () => {
  const today = "2026-11-15";
  it("defaults to the last 30 days, not 7", () => {
    expect(agentFilter({}, today)).toMatchObject({ from: "2026-10-17", to: "2026-11-15" });
  });
  it("reads '90 hari terakhir' from days", () => {
    expect(agentFilter({ days: 90 }, today)).toMatchObject({ from: "2026-08-18", to: "2026-11-15" });
  });
  it("lets exact dates win over days", () => {
    expect(agentFilter({ days: 90, from: "2026-11-01", to: "2026-11-07" }, today)).toMatchObject({ from: "2026-11-01", to: "2026-11-07" });
  });
  it("ignores a malformed date instead of failing the question", () => {
    expect(agentFilter({ from: "kemarin" }, today)).toMatchObject({ from: "2026-10-17", to: "2026-11-15" });
  });
});

describe("general claims", async () => {
  const { narration, hasGeneralClaim } = await import("@/server/agent/slots");
  it.each([
    "Pembeli biasanya memilih dari foto dulu.",
    "Pendaftaran anggota baru paling sering terjadi di meja kas, pelanggan cenderung lupa.",
    "Kebanyakan pelanggan membayar tunai.",
  ])("refuses %j", (text) => {
    expect(hasGeneralClaim(text)).toBe(true);
    expect(() => narration(text, {})).toThrow();
  });
  it("lets a plain statement about the table through", () => {
    expect(hasGeneralClaim("Ada 14 hidangan dijual yang belum punya foto.")).toBe(false);
    expect(hasGeneralClaim("Tunai tetap yang terbesar.")).toBe(false);
  });
});
