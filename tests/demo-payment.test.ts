import { describe, expect, it } from "vitest";
import { DEMO_VIRTUAL_ACCOUNT_NUMBER, createDemoOrder } from "@/lib/ordering/demo-payment";

describe("demo payment contract", () => {
  it("creates a clearly marked, integer-IDR demonstration order", () => {
    expect(createDemoOrder({ id: "NSTRO-DEMO-123", tenantId: "tenant_nostro_cafe", amountRupiah: 45000, paymentChannel: "QRIS" })).toEqual({
      id: "NSTRO-DEMO-123", tenantId: "tenant_nostro_cafe", amountRupiah: 45000, paymentChannel: "QRIS", status: "DEMO_VERIFIED",
    });
  });

  it("does not permit fractional or zero-value demo orders", () => {
    expect(() => createDemoOrder({ id: "x", tenantId: "tenant_nostro_cafe", amountRupiah: 0, paymentChannel: "VIRTUAL_ACCOUNT" })).toThrow("positive whole-IDR");
    expect(() => createDemoOrder({ id: "x", tenantId: "tenant_nostro_cafe", amountRupiah: 12.5, paymentChannel: "VIRTUAL_ACCOUNT" })).toThrow("positive whole-IDR");
  });

  it("uses a visibly formatted demo-only VA number", () => {
    expect(DEMO_VIRTUAL_ACCOUNT_NUMBER).toBe("8808 0812 3456 7890");
  });
});
