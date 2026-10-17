import { describe, expect, it } from "vitest";
import { checkoutMode } from "@/lib/ordering/checkout-mode";
import { demoPrefix } from "@/lib/ordering/demo-payment";

const gateway = { provider: "midtrans" as const, clientKey: "SB-Mid-client-x", scriptUrl: "https://app.sandbox.midtrans.com/snap/snap.js" };

describe("which checkout a guest sees (#162)", () => {
  it("sends counter, bill and connected online orders to the server", () => {
    expect(checkoutMode({ guestPayment: { TAKEAWAY: "counter" } }, "TAKEAWAY", "production")).toEqual({ kind: "server", payment: "counter" });
    expect(checkoutMode({ guestPayment: { DINE_IN: "bill" } }, "DINE_IN", "production")).toEqual({ kind: "server", payment: "bill" });
    expect(checkoutMode({ guestPayment: { TAKEAWAY: "online" }, onlinePayment: gateway }, "TAKEAWAY", "production")).toEqual({ kind: "server", payment: "online" });
  });

  it("never shows the demo for a real store paid online without a gateway, in any environment", () => {
    for (const env of ["production", "development", undefined]) {
      expect(checkoutMode({ guestPayment: { TAKEAWAY: "online" } }, "TAKEAWAY", env)).toEqual({ kind: "unavailable" });
    }
  });

  it("keeps the demo for the fixture menu only outside production", () => {
    expect(checkoutMode({}, "TAKEAWAY", "development")).toEqual({ kind: "demo" });
    expect(checkoutMode({}, "TAKEAWAY", "production")).toEqual({ kind: "unavailable" });
  });

  it("numbers a demo order with the merchant's own prefix", () => {
    expect(demoPrefix("kedai-qa-satu")).toBe("KEDAI");
    expect(demoPrefix("nostro-cafe")).toBe("NOSTR");
    expect(demoPrefix("---")).toBe("DEMO");
  });
});
