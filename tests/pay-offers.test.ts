import { beforeEach, describe, expect, it, vi } from "vitest";
import type { PaySetup } from "@/server/payments/pay/client";

vi.mock("server-only", () => ({}));
const { payOnlineMethods, payOnlineMethodsFor, forgetPayOffers } = await import("@/server/payments/pay/offers");

/** Which online methods a guest may be offered, from Servana Pay's setup (PAY-07). */
const STORE = "4e0d0000-0000-4000-8000-000000000101";
const OTHER_STORE = "4e0d0000-0000-4000-8000-0000000001ff";

const gatewayOf = (status: PaySetup["gateways"][number]["status"], methods: PaySetup["gateways"][number]["methods"]): PaySetup => ({
  stores: [],
  gateways: [{ provider: "singapay", environment: "sandbox", status, verified_at: null, supported_methods: [], methods }],
});
const row = (method: string, enabled: boolean, store_id: string | null) => ({ method, store_id, enabled, min_amount: null, max_amount: null });

describe("payOnlineMethods", () => {
  it("lets a store's own setting decide, on or off, and the merchant-wide one speak when the store has none", () => {
    const setup = gatewayOf("sandbox_ok", [row("qris", true, null), row("va_bca", true, null), row("va_bca", false, STORE), row("va_mandiri", false, null), row("va_mandiri", true, STORE)]);
    expect([...payOnlineMethods(setup, STORE)].sort()).toEqual(["qris", "va_mandiri"]);
    expect([...payOnlineMethods(setup, OTHER_STORE)].sort()).toEqual(["qris", "va_bca"]);
  });

  it("offers nothing from a gateway that has not passed its test, and everything from an active one", () => {
    expect(payOnlineMethods(gatewayOf("draft", [row("qris", true, null)]), STORE).size).toBe(0);
    expect(payOnlineMethods(gatewayOf(null, [row("qris", true, null)]), STORE).size).toBe(0);
    expect([...payOnlineMethods(gatewayOf("active", [row("qris", true, null)]), STORE)]).toEqual(["qris"]);
  });
});

describe("payOnlineMethodsFor", () => {
  const setup = gatewayOf("sandbox_ok", [row("qris", true, null)]);
  beforeEach(() => forgetPayOffers());

  it("reads Pay once for 30 seconds, and again after", async () => {
    const load = vi.fn(async () => setup);
    let clock = 1_000_000;
    expect([...(await payOnlineMethodsFor("m1", STORE, load, () => clock))]).toEqual(["qris"]);
    clock += 29_000;
    await payOnlineMethodsFor("m1", STORE, load, () => clock);
    expect(load).toHaveBeenCalledTimes(1);
    clock += 2_000;
    await payOnlineMethodsFor("m1", STORE, load, () => clock);
    expect(load).toHaveBeenCalledTimes(2);
    // A clock that stepped back does not keep the old answer.
    await payOnlineMethodsFor("m1", STORE, load, () => clock - 60_000);
    expect(load).toHaveBeenCalledTimes(3);
  });

  it("offers nothing when Pay cannot be read, asks again after 5 seconds, and keeps merchants apart", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    let up = false;
    const load = vi.fn(async (id: string) => {
      if (id === "m1" && !up) throw new Error("down");
      return setup;
    });
    let clock = 1_000_000;
    expect((await payOnlineMethodsFor("m1", STORE, load, () => clock)).size).toBe(0);
    expect([...(await payOnlineMethodsFor("m2", STORE, load, () => clock))]).toEqual(["qris"]);
    clock += 4_000;
    expect((await payOnlineMethodsFor("m1", STORE, load, () => clock)).size).toBe(0);
    expect(load).toHaveBeenCalledTimes(2);
    up = true;
    clock += 2_000;
    expect([...(await payOnlineMethodsFor("m1", STORE, load, () => clock))]).toEqual(["qris"]);
    expect(log).toHaveBeenCalled();
    log.mockRestore();
  });

  it("treats a merchant Pay does not know (no setup) as nothing online", async () => {
    expect((await payOnlineMethodsFor("m3", STORE, async () => null, () => 1)).size).toBe(0);
  });
});
