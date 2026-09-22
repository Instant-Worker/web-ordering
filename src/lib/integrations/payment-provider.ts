export interface PaymentRequest {
  tenantId: string;
  paymentIntentId: string;
  amountRupiah: number;
  currency: "IDR";
}

export interface CheckoutSession {
  provider: "FIXTURE" | "MIDTRANS";
  paymentIntentId: string;
  status: "NOT_CONFIGURED" | "READY";
  snapToken: string | null;
}

export interface PaymentProvider {
  createCheckout(input: PaymentRequest): Promise<CheckoutSession>;
}

export class FixturePaymentProvider implements PaymentProvider {
  async createCheckout(input: PaymentRequest): Promise<CheckoutSession> {
    if (!Number.isInteger(input.amountRupiah) || input.amountRupiah <= 0) {
      throw new Error("Payment amount must be a positive integer rupiah value");
    }

    return {
      provider: "FIXTURE",
      paymentIntentId: input.paymentIntentId,
      status: "NOT_CONFIGURED",
      snapToken: null,
    };
  }
}
