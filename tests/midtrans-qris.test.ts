import { describe, expect, it } from "vitest";
import { PaymentProviderError } from "@/lib/integrations/payment-provider";
import { MidtransPaymentProvider } from "@/server/payments/midtrans/adapter";
import type { MidtransHttpRequest, MidtransHttpResponse } from "@/server/payments/midtrans/transport";

/* The Midtrans Core API QRIS charge and cancel behind the provider port (#154). Assumed shapes; see adapter.ts. */
const SERVER_KEY = "SB-Mid-server-TESTONLYabcdWXYZ";
const ID = "0b8a6f5e-1c2d-4e3f-8a9b-0c1d2e3f4a5b";

function provider(answers: MidtransHttpResponse[]) {
  const requests: MidtransHttpRequest[] = [];
  const transport = async (request: MidtransHttpRequest) => {
    requests.push(request);
    return answers.shift() ?? { status: 500, body: null };
  };
  return { requests, midtrans: new MidtransPaymentProvider({ environment: "sandbox", serverKey: SERVER_KEY }, transport) };
}

describe("Midtrans QRIS charge", () => {
  it("charges the exact rupiah amount for the payment id, with the expiry, and reads the QR", async () => {
    const { requests, midtrans } = provider([{ status: 200, body: { status_code: "201", order_id: ID, transaction_status: "pending", qr_string: "000201QR" } }]);
    expect(await midtrans.createQrisCharge({ providerPaymentId: ID, amountRupiah: 45_500, currency: "IDR", expiryMinutes: 15 })).toEqual({ providerPaymentId: ID, qrString: "000201QR" });
    expect(requests[0]).toMatchObject({ method: "POST", url: "https://api.sandbox.midtrans.com/v2/charge" });
    expect(requests[0].headers["idempotency-key"]).toBe(ID);
    expect(JSON.parse(requests[0].body!)).toEqual({
      payment_type: "qris",
      transaction_details: { order_id: ID, gross_amount: 45_500 },
      qris: { acquirer: "gopay" },
      custom_expiry: { expiry_duration: 15, unit: "minute" },
    });
  });

  it("refuses a fraction of a rupiah before calling, and reads an error in the body as a refusal", async () => {
    const { requests, midtrans } = provider([{ status: 200, body: { status_code: "406", status_message: "Duplicate order ID" } }]);
    await expect(midtrans.createQrisCharge({ providerPaymentId: ID, amountRupiah: 10.5, currency: "IDR", expiryMinutes: 15 })).rejects.toThrow(PaymentProviderError);
    expect(requests).toHaveLength(0);
    const refused = await midtrans.createQrisCharge({ providerPaymentId: ID, amountRupiah: 10_000, currency: "IDR", expiryMinutes: 15 }).catch((e: PaymentProviderError) => e);
    expect(refused).toBeInstanceOf(PaymentProviderError);
    expect((refused as PaymentProviderError).retryable).toBe(false);
  });

  it("treats a 5xx and an answer without a QR as worth retrying", async () => {
    const { midtrans } = provider([{ status: 503, body: null }, { status: 200, body: { status_code: "201", order_id: ID } }]);
    for (let i = 0; i < 2; i++) {
      const error = await midtrans.createQrisCharge({ providerPaymentId: ID, amountRupiah: 10_000, currency: "IDR", expiryMinutes: 15 }).catch((e: PaymentProviderError) => e);
      expect((error as PaymentProviderError).retryable).toBe(true);
    }
  });

  it("cancels, and reads the status instead when it is too late to cancel", async () => {
    const cancelled = provider([{ status: 200, body: { status_code: "200", order_id: ID, transaction_status: "cancel", gross_amount: "10000.00" } }]);
    expect(await cancelled.midtrans.cancel(ID)).toMatchObject({ state: "cancelled" });
    expect(cancelled.requests[0].url).toBe(`https://api.sandbox.midtrans.com/v2/${ID}/cancel`);
    const late = provider([
      { status: 200, body: { status_code: "412", status_message: "Transaction status cannot be updated." } },
      { status: 200, body: { status_code: "200", order_id: ID, transaction_status: "settlement", transaction_id: "tx-1", gross_amount: "10000.00" } },
    ]);
    expect(await late.midtrans.cancel(ID)).toMatchObject({ state: "paid", grossAmountRupiah: 10_000, transactionId: "tx-1" });
  });
});
