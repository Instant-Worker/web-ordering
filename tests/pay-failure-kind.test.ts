import { describe, expect, it } from "vitest";
import { PaymentProviderError } from "@/lib/integrations/payment-provider";
import { NOT_READY_TEXT, payFailureKind } from "@/app/admin/(app)/m/[merchant]/payments/pay/setup";

const failed = (code: string | null) => new PaymentProviderError("pay", false, { code });

describe("Why Servana Pay cannot be read (#1409)", () => {
  it("tells a merchant Pay does not know from a Pay that cannot be reached", () => {
    expect(payFailureKind(failed("merchant_not_granted"))).toBe("not_registered");
    expect(payFailureKind(failed("merchant_not_found"))).toBe("not_registered");
    expect(payFailureKind(failed("timeout"))).toBe("unreachable");
    expect(payFailureKind(failed(null))).toBe("unreachable");
  });

  it("sends an unregistered merchant to the operator, not to a reload", () => {
    expect(NOT_READY_TEXT.not_registered).toContain("Hubungi operator Servana");
    expect(NOT_READY_TEXT.not_registered).not.toContain("Muat ulang");
  });
});
