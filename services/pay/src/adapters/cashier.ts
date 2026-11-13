import type { ChargeSnapshot, ProviderAdapter } from "../adapter.ts";

/**
 * The cashier is not a gateway: money taken at the counter (cash, EDC, card tap) is recorded by
 * `confirm-cashier`, never reported by a gateway. This adapter only lets a `cashier` payment go through
 * the same path as the others. It makes no call, cannot cancel, and cannot refund (a refund is manual).
 */
export const CASHIER_PROVIDER = "cashier";

export const cashierAdapter: ProviderAdapter = {
  id: CASHIER_PROVIDER,
  capabilities: () => ({ methods: [{ method: "cashier", minAmount: 1 }], cancel: "none", refund: { full: false, partial: false, unsupportedMethods: ["cashier"] }, webhookAuth: "hmac", lateSettlement: false }),
  async createCharge() {
    return { instruction: { kind: "cashier" }, providerFee: null };
  },
  async getCharge(_cfg, providerRef): Promise<ChargeSnapshot> {
    return { providerRef, state: "pending", paidAmount: null, paidAt: null, providerFee: null };
  },
};
