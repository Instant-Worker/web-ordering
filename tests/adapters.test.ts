import { describe, expect, it } from "vitest";
import { FixturePaymentProvider } from "@/lib/integrations/payment-provider";
import { FixturePosAdapter } from "@/lib/integrations/pos-adapter";

describe("fixture POS adapter", () => {
  it("returns a tenant-scoped menu snapshot", async () => {
    const adapter = new FixturePosAdapter();
    const snapshot = await adapter.getMenuSnapshot("tenant_nostro_cafe");

    expect(snapshot.tenantId).toBe("tenant_nostro_cafe");
    expect(snapshot.source).toBe("FIXTURE");
  });

  it("rejects cross-tenant reads", async () => {
    const adapter = new FixturePosAdapter();

    await expect(adapter.getMenuSnapshot("tenant_other")).rejects.toThrow(
      "does not belong to the requested tenant",
    );
  });
});

describe("fixture payment provider", () => {
  it("returns a non-chargeable setup state", async () => {
    const provider = new FixturePaymentProvider();
    const session = await provider.createCheckout({
      tenantId: "tenant_nostro_cafe",
      paymentIntentId: "paymentIntent_preview_1",
      amountRupiah: 123000,
      currency: "IDR",
    });

    expect(session).toMatchObject({
      provider: "FIXTURE",
      status: "NOT_CONFIGURED",
      snapToken: null,
    });
  });

  it("rejects fractional rupiah", async () => {
    const provider = new FixturePaymentProvider();

    await expect(
      provider.createCheckout({
        tenantId: "tenant_nostro_cafe",
        paymentIntentId: "paymentIntent_preview_2",
        amountRupiah: 123.5,
        currency: "IDR",
      }),
    ).rejects.toThrow("positive integer rupiah");
  });
});
