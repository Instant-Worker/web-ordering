import { describe, expect, it, vi } from "vitest";
import { PaymentProviderError } from "@/lib/integrations/payment-provider";
import { classifyPaymentFailure, paymentFailureMessage } from "@/lib/payments/failure";
import { limitItems } from "@/lib/ordering/cart";
import { orderErrorAction } from "@/lib/ordering/checkout-v2";

vi.mock("server-only", () => ({}));
const { payOnlineRanges } = await import("@/server/payments/pay/offers");

const refusal = (code: string, details: Record<string, unknown> = {}, retryable = false) => new PaymentProviderError("x", retryable, { status: 422, code, details });

describe("classifyPaymentFailure", () => {
  it("tells a total under the minimum from one over the maximum, with the number", () => {
    expect(classifyPaymentFailure(refusal("amount_out_of_range", { min: 10_000 }), 500)).toEqual({ reason: "below_minimum", min: 10_000 });
    expect(classifyPaymentFailure(refusal("amount_out_of_range", { min: 1_000, max: 20_000_000 }), 30_000_000)).toEqual({ reason: "above_maximum", min: 1_000, max: 20_000_000 });
    expect(classifyPaymentFailure(refusal("amount_out_of_range", { side: "min" }), 100)).toEqual({ reason: "below_minimum" });
  });
  it("names the phone number, the method, a timeout and a plain refusal", () => {
    expect(classifyPaymentFailure(refusal("phone_invalid"), 5_000).reason).toBe("phone_invalid");
    expect(classifyPaymentFailure(refusal("method_not_enabled"), 5_000).reason).toBe("method_unavailable");
    expect(classifyPaymentFailure(new PaymentProviderError("Servana Pay did not answer", true), 5_000).reason).toBe("timeout");
    expect(classifyPaymentFailure(refusal("provider_refused"), 100).reason).toBe("refused");
    // A 502 from Pay is a gateway that did not answer: it is retryable, so the guest is told to try again.
    expect(classifyPaymentFailure(refusal("provider_unavailable", {}, true), 5_000).reason).toBe("timeout");
  });
});

describe("paymentFailureMessage", () => {
  it("says what is wrong, what to do and that no money moved", () => {
    const below = paymentFailureMessage({ reason: "below_minimum", min: 1_000 }, { amount: 500, method: "dana" });
    expect(below).toContain("Rp500");
    expect(below).toContain("minimal bayar online lewat DANA, yaitu Rp1.000");
    expect(below).toContain("Tambah pesanan atau pilih Bayar di kasir");
    expect(below).toContain("Belum ada uang yang ditarik");
    for (const reason of ["above_maximum", "phone_invalid", "method_unavailable", "timeout", "refused"] as const) {
      const message = paymentFailureMessage({ reason, max: 20_000_000 }, { amount: 30_000_000, method: "ovo" });
      expect(message).toContain("Belum ada uang yang ditarik");
      expect(message).toMatch(/Pilih|Periksa|Coba/);
    }
  });
  it("offers the cart for amount errors and leaves phone errors at the field", () => {
    expect(orderErrorAction("payment_below_minimum")).toBe("cart");
    expect(orderErrorAction("payment_timeout")).toBe("retry");
    expect(orderErrorAction("payment_phone_invalid")).toBe("none");
  });
});

describe("limits the guest page shows", () => {
  const setup = {
    stores: [],
    gateways: [
      {
        provider: "singapay",
        environment: "sandbox" as const,
        status: "active" as const,
        verified_at: null,
        supported_methods: [{ method: "va_bca", min_amount: 10_000, max_amount: 10_000_000 }, { method: "ewallet_dana", min_amount: 1_000, max_amount: 20_000_000 }, { method: "qris", min_amount: 1_000, max_amount: null }],
        methods: [
          { method: "va_bca", store_id: null, enabled: true, min_amount: null, max_amount: null },
          { method: "ewallet_dana", store_id: null, enabled: true, min_amount: 2_000, max_amount: null },
          { method: "qris", store_id: null, enabled: true, min_amount: null, max_amount: null },
          { method: "va_bni", store_id: null, enabled: false, min_amount: null, max_amount: null },
        ],
      },
    ],
  };
  it("takes the stricter of the gateway's limit and the store's", () => {
    const ranges = payOnlineRanges(setup, "s1");
    expect(ranges.get("va_bca")).toEqual({ min: 10_000, max: 10_000_000 });
    expect(ranges.get("ewallet_dana")).toEqual({ min: 2_000, max: 20_000_000 });
    expect(ranges.get("qris")).toEqual({ min: 1_000, max: null });
    expect(ranges.has("va_bni")).toBe(false);
  });
  it("lists channels left out only by the total, with the number", () => {
    const item = (title: string, side: "min" | "max", amount: string) => `${title} (${side} ${amount})`;
    const limits = { VIRTUAL_ACCOUNT: [{ min: 10_000, max: null }], DANA: [{ min: 1_000, max: null }] };
    const text = limitItems(["QRIS", "VIRTUAL_ACCOUNT", "DANA"], limits, 500, ["QRIS"], (c) => c, item);
    expect(text).toBe("VIRTUAL_ACCOUNT (min Rp10.000), DANA (min Rp1.000)");
    expect(limitItems(["QRIS", "VIRTUAL_ACCOUNT"], limits, 12_000, ["QRIS", "VIRTUAL_ACCOUNT"], (c) => c, item)).toBe("");
  });
});
