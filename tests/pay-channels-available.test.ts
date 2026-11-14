import { describe, expect, it, vi } from "vitest";
vi.mock("server-only", () => ({}));

// A merchant on Servana Pay with the gateway on: what Studio may switch on (PAY-13, #1426).
vi.mock("@/server/payments/providers", async () => {
  const { payMethodOf } = await import("@/lib/payments/pay-methods");
  return { SERVANA_PAY: "servana_pay", isGatewayOn: async () => ({ integrationId: "i", providerCode: "servana_pay", name: "Servana Pay" }), gatewayCanTake: (_p: string, code: string) => payMethodOf(code) !== null };
});
const { availablePayChannels } = await import("@/server/payments/pay-channels");

describe("channels available on Servana Pay", () => {
  it("offers QRIS, virtual account, e-wallet and Bayar di kasir, and not card (owner, 14 Nov 2026)", async () => {
    expect([...(await availablePayChannels({} as never, "m"))].sort()).toEqual(["ewallet", "pay_at_counter", "qris", "virtual_account"]);
  });
});
