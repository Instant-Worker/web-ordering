import type { ChargeInput, ChargeSnapshot, ProviderAdapter, ProviderCapabilities, RefundInput, RefundResult } from "../adapter.ts";
import { ProviderError } from "../adapter.ts";

/**
 * A gateway that lives in memory, for tests and local runs. It makes no network call. The test
 * moves a charge with `markPaid` and reads what Pay asked for from `charges` and `refunds`.
 */
export function createFakeAdapter(overrides: Partial<ProviderCapabilities> = {}) {
  const charges = new Map<string, ChargeInput & { snapshot: ChargeSnapshot }>();
  const refunds = new Map<string, RefundInput>();
  const caps: ProviderCapabilities = {
    methods: [
      { method: "qris", minAmount: 1, maxExpirySeconds: 3600 },
      { method: "va_bca", minAmount: 10_000 },
    ],
    cancel: "api",
    refund: { full: true, partial: true, unsupportedMethods: ["va_bca"] },
    webhookAuth: "hmac",
    lateSettlement: true,
    ...overrides,
  };
  const state = { failCreate: false, refuseCreate: false, failAfterCreate: false, failRefund: false, refundOutcome: "succeeded" as RefundResult["outcome"] };

  const adapter: ProviderAdapter = {
    id: "fake",
    capabilities: () => caps,
    async createCharge(_cfg, input) {
      if (state.failCreate) throw new ProviderError("fake gateway is down", true);
      if (state.refuseCreate) throw new ProviderError("fake gateway said no", false);
      // The same idempotency key returns the same charge, like a real gateway would.
      const existing = [...charges.values()].find((c) => c.idempotencyKey === input.idempotencyKey);
      const stored = existing ?? { ...input, snapshot: { providerRef: input.providerRef, state: "pending" as const, paidAmount: null, paidAt: null, providerFee: null } };
      charges.set(stored.providerRef, stored);
      // The gateway took the charge but the answer never reached Pay (a timeout, or a commit that failed after it).
      if (state.failAfterCreate) throw new ProviderError("fake gateway answered too late", true);
      return { instruction: { kind: "qr_string", value: `FAKEQR:${stored.providerRef}:${stored.amount}` }, providerFee: null };
    },
    async getCharge(_cfg, providerRef) {
      const charge = charges.get(providerRef);
      return charge ? charge.snapshot : { providerRef, state: "not_found", paidAmount: null, paidAt: null, providerFee: null };
    },
    async cancelCharge(_cfg, providerRef) {
      const charge = charges.get(providerRef);
      if (!charge) throw new ProviderError("no such charge", false);
      if (charge.snapshot.state === "pending") charge.snapshot = { ...charge.snapshot, state: "cancelled" };
      return charge.snapshot;
    },
    async refund(_cfg, input) {
      if (state.failRefund) throw new ProviderError("fake gateway is down", true);
      refunds.set(input.idempotencyKey, input);
      return { outcome: state.refundOutcome, providerRefundRef: `fakerefund:${input.idempotencyKey}`, message: null };
    },
  };

  return {
    adapter,
    charges,
    refunds,
    state,
    /** The guest paid: the gateway now reports it. `amount` defaults to the charge amount. */
    markPaid(providerRef: string, opts: { amount?: number; paidAt?: Date } = {}): ChargeSnapshot {
      const charge = charges.get(providerRef);
      if (!charge) throw new Error(`no fake charge ${providerRef}`);
      charge.snapshot = { providerRef, state: "paid", paidAmount: opts.amount ?? charge.amount, paidAt: opts.paidAt ?? null, providerFee: null };
      return charge.snapshot;
    },
  };
}
