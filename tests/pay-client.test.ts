import { createHmac } from "node:crypto";
import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

import { PaymentProviderError } from "@/lib/integrations/payment-provider";
import { PayPaymentProvider, payState, type PayHttpRequest, type PayHttpResponse } from "@/server/payments/pay/client";
import { payConfigFromEnv } from "@/server/payments/pay/config";
import { handlePayEvent, verifyPaySignature } from "@/server/payments/pay/webhook";
import { gatewayCanTake } from "@/server/payments/providers";

const MERCHANT = "11111111-1111-4111-8111-111111111111";
const PAYMENT = "22222222-2222-4222-8222-222222222222";
const config = { baseUrl: "https://pay.test/v1", clientId: "c", clientSecret: "s" };

function fake(routes: (req: PayHttpRequest) => PayHttpResponse) {
  const calls: PayHttpRequest[] = [];
  const transport = async (req: PayHttpRequest) => {
    calls.push(req);
    if (req.url.endsWith("/auth/token")) return { status: 200, body: { access_token: "jwt", expires_in: 600 } };
    return routes(req);
  };
  return { calls, provider: new PayPaymentProvider(config, MERCHANT, transport) };
}

describe("Servana Pay provider", () => {
  it("maps Pay statuses to contract states", () => {
    expect(payState("paid", null)).toBe("paid");
    expect(payState("paid", "review")).toBe("review");
    expect(payState("pending", "grace")).toBe("pending");
    expect(payState("refunded", null)).toBe("other");
    expect(payState("cancelled", null)).toBe("cancelled");
  });

  it("creates a QRIS charge with integer rupiah and a stable idempotency key", async () => {
    const { calls, provider } = fake(() => ({ status: 201, body: { payment_id: "p1", instruction: { kind: "qr_string", value: "000201QR" } } }));
    const qr = await provider.createQrisCharge({ providerPaymentId: PAYMENT, amountRupiah: 25000, currency: "IDR", expiryMinutes: 5 });
    expect(qr).toMatchObject({ qrString: "000201QR", providerTransactionId: "p1" });
    const create = calls.find((c) => c.url.endsWith("/payments"))!;
    expect(create.headers["idempotency-key"]).toBe(`order-payment:${PAYMENT}`);
    expect(JSON.parse(create.body!)).toMatchObject({ merchant_id: MERCHANT, reference: PAYMENT, amount: 25000, method: "qris", expires_in: 300 });
    expect(create.headers.authorization).toBe("Bearer jwt");
  });

  it("opens a virtual account for the bank the guest picked and puts its number in the token (PAY-13)", async () => {
    const { calls, provider } = fake(() => ({ status: 201, body: { payment_id: "p2", instruction: { kind: "va_number", bank: "bni", number: "7872000000010142", expires_at: "2026-11-14T07:00:00Z" } } }));
    const session = await provider.createCheckout({ providerPaymentId: PAYMENT, amountRupiah: 45000, currency: "IDR", items: [], methods: ["va_bni"], expiryMinutes: 15, finishUrl: null, customer: null });
    expect(session).toMatchObject({ providerPaymentId: PAYMENT, token: "7872000000010142", redirectUrl: "" });
    expect(JSON.parse(calls.find((c) => c.url.endsWith("/payments"))!.body!)).toMatchObject({ method: "va_bni", amount: 45000 });
  });

  it("asks Pay for a wallet by its Pay name, sends the phone only for the payment, and returns the wallet's link", async () => {
    const { calls, provider } = fake(() => ({ status: 201, body: { payment_id: "p3", instruction: { kind: "redirect_url", url: "https://pay.example/c/1" } } }));
    const session = await provider.createCheckout({ providerPaymentId: PAYMENT, amountRupiah: 45000, currency: "IDR", items: [], methods: ["ovo"], expiryMinutes: 15, finishUrl: null, customer: { firstName: "Sari", phone: "081234567890" } });
    expect(session).toMatchObject({ token: "https://pay.example/c/1", redirectUrl: "https://pay.example/c/1" });
    expect(JSON.parse(calls.find((c) => c.url.endsWith("/payments"))!.body!)).toMatchObject({ method: "ewallet_ovo", metadata: { customer_phone: "081234567890", customer_name: "Sari" } });
  });

  it("takes an OVO push with no link as a payment to approve in the app (PAY-13)", async () => {
    const { provider } = fake(() => ({ status: 201, body: { payment_id: "p4", instruction: { kind: "app_push", wallet: "ovo" } } }));
    const session = await provider.createCheckout({ providerPaymentId: PAYMENT, amountRupiah: 45000, currency: "IDR", items: [], methods: ["ovo"], expiryMinutes: 15, finishUrl: null, customer: { firstName: null, phone: "081234567890" } });
    expect(session).toMatchObject({ token: "ovo", redirectUrl: "" });
  });

  it("refuses a method Pay cannot take, without calling Pay", async () => {
    const { calls, provider } = fake(() => ({ status: 201, body: {} }));
    await expect(provider.createCheckout({ providerPaymentId: PAYMENT, amountRupiah: 45000, currency: "IDR", items: [], methods: ["gopay"], expiryMinutes: 15, finishUrl: null, customer: null })).rejects.toMatchObject({ retryable: false });
    expect(calls.filter((c) => c.url.endsWith("/payments"))).toHaveLength(0);
  });

  it("reports a paid wallet payment with Order's own method code", async () => {
    const { provider } = fake(() => ({ status: 200, body: { data: [{ payment_id: "p3", reference: PAYMENT, amount: 45000, status: "paid", method: "ewallet_dana" }] } }));
    expect(await provider.getStatus(PAYMENT)).toMatchObject({ state: "paid", methodCode: "dana", paymentType: "ewallet_dana" });
  });

  it("reads status by reference and returns the amount and Pay id for the order's checks", async () => {
    const { provider } = fake(() => ({ status: 200, body: { data: [{ payment_id: "p1", reference: PAYMENT, amount: 25000, status: "paid", method: "qris" }] } }));
    expect(await provider.getStatus(PAYMENT)).toMatchObject({ state: "paid", transactionId: "p1", grossAmountRupiah: 25000, methodCode: "qris" });
  });

  it("asks Pay to ask the gateway now for a manual check, by Pay's own id, and reads the answer", async () => {
    const { calls, provider } = fake((req) =>
      req.url.includes("?refresh=true")
        ? { status: 200, body: { payment_id: "p1", reference: PAYMENT, status: "paid", amount: 25000, method: "qris" } }
        : { status: 200, body: { data: [{ payment_id: "p1", reference: PAYMENT, status: "pending", amount: 25000, method: "qris" }] } });
    expect(await provider.refreshStatus(PAYMENT)).toMatchObject({ state: "paid", transactionId: "p1", grossAmountRupiah: 25000, methodCode: "qris" });
    const paths = calls.filter((c) => !c.url.endsWith("/auth/token")).map((c) => `${c.method} ${c.url.replace(config.baseUrl, "")}`);
    expect(paths[0]).toMatch(/^GET \/payments\?/);
    expect(paths[1]).toBe("GET /payments/p1?refresh=true");
    // A plain status read never asks the gateway.
    expect((await provider.getStatus(PAYMENT)).state).toBe("pending");
  });

  it("says not_found for a manual check Pay has no payment for, and marks a Pay refusal by its status", async () => {
    const none = fake(() => ({ status: 200, body: { data: [] } }));
    expect((await none.provider.refreshStatus(PAYMENT)).state).toBe("not_found");
    const down = fake((req) => (req.url.includes("?refresh=true") ? { status: 503, body: {} } : { status: 200, body: { data: [{ payment_id: "p1", reference: PAYMENT, status: "pending", amount: 25000, method: "qris" }] } }));
    await expect(down.provider.refreshStatus(PAYMENT)).rejects.toMatchObject({ retryable: true });
  });

  it("says not_found when Pay has no payment for the reference, and ignores another reference", async () => {
    const { provider } = fake(() => ({ status: 200, body: { data: [{ payment_id: "x", reference: "other", amount: 1, status: "paid" }] } }));
    expect((await provider.getStatus(PAYMENT)).state).toBe("not_found");
  });

  it("marks 5xx retryable and 4xx not", async () => {
    const down = fake(() => ({ status: 503, body: null }));
    await expect(down.provider.getStatus(PAYMENT)).rejects.toMatchObject({ retryable: true });
    const bad = fake(() => ({ status: 422, body: { error: { code: "method_not_enabled" } } }));
    await expect(bad.provider.createQrisCharge({ providerPaymentId: PAYMENT, amountRupiah: 1000, currency: "IDR", expiryMinutes: 5 })).rejects.toMatchObject({ retryable: false });
  });

  it("refuses a refund Pay rejects and treats a pending-manual one as not returned", async () => {
    const rejected = fake((req) => (req.url.includes("/refunds") ? { status: 422, body: { error: { code: "refund_not_supported", message: "no" } } } : { status: 200, body: { data: [{ payment_id: "p1", reference: PAYMENT, amount: 1, status: "paid" }] } }));
    expect((await rejected.provider.refund({ providerPaymentId: PAYMENT, amountRupiah: 1000, reason: "x", idempotencyKey: "k" })).outcome).toBe("refused");
    const manual = fake((req) => (req.url.includes("/refunds") ? { status: 201, body: { refund_id: "r1", status: "pending_manual", mode: "manual" } } : { status: 200, body: { data: [{ payment_id: "p1", reference: PAYMENT, amount: 1, status: "paid" }] } }));
    expect((await manual.provider.refund({ providerPaymentId: PAYMENT, amountRupiah: 1000, reason: "x", idempotencyKey: "k" })).outcome).toBe("refused");
  });

  it("counts a refund as returned only when Pay says succeeded, and caps the payment window at Pay's 24 hours", async () => {
    const refund = (status: string) => fake((req) => (req.url.includes("/refunds") ? { status: 201, body: { refund_id: "r1", status } } : { status: 200, body: { data: [{ payment_id: "p1", reference: PAYMENT, amount: 1, status: "paid" }] } }));
    const ask = { providerPaymentId: PAYMENT, amountRupiah: 1000, reason: "x", idempotencyKey: "k" };
    expect((await refund("succeeded").provider.refund(ask)).outcome).toBe("refunded");
    expect((await refund("pending").provider.refund(ask)).outcome).toBe("refused");
    const { calls, provider } = fake(() => ({ status: 201, body: { payment_id: "p1", instruction: { kind: "qr_string", value: "QR" } } }));
    await provider.createQrisCharge({ providerPaymentId: PAYMENT, amountRupiah: 1000, currency: "IDR", expiryMinutes: 5000 });
    expect(JSON.parse(calls.find((c) => c.url.endsWith("/payments"))!.body!).expires_in).toBe(86_400);
  });

  it("rejects a non-integer amount before calling Pay", async () => {
    const { calls, provider } = fake(() => ({ status: 201, body: {} }));
    await expect(provider.createQrisCharge({ providerPaymentId: PAYMENT, amountRupiah: 10.5, currency: "IDR", expiryMinutes: 5 })).rejects.toBeInstanceOf(PaymentProviderError);
    expect(calls).toHaveLength(0);
  });
});

describe("Pay webhook signature", () => {
  const secret = "whsec";
  const sign = (body: string, t: number) => `t=${t},v1=${createHmac("sha256", secret).update(`${t}.${body}`).digest("hex")}`;
  const now = Date.now();
  const t = Math.floor(now / 1000);

  it("accepts a good signature and rejects tampering, wrong secret, old timestamps and junk", () => {
    expect(verifyPaySignature(sign("{}", t), "{}", secret, now)).toBe(true);
    expect(verifyPaySignature(sign("{}", t), "{ }", secret, now)).toBe(false);
    expect(verifyPaySignature(sign("{}", t), "{}", "other", now)).toBe(false);
    expect(verifyPaySignature(sign("{}", t - 600), "{}", secret, now)).toBe(false);
    expect(verifyPaySignature("garbage", "{}", secret, now)).toBe(false);
    expect(verifyPaySignature(null, "{}", secret, now)).toBe(false);
  });
});

describe("Pay event handling", () => {
  const noDb = {} as never;
  it("refuses a malformed event and acknowledges a reference that is not one of our payment ids, without touching the database", async () => {
    expect(await handlePayEvent(noDb, { nope: 1 })).toEqual({ status: 400, outcome: "invalid" });
    expect(await handlePayEvent(noDb, { type: "payment.paid", merchant_id: MERCHANT, data: { reference: "order-42" } })).toEqual({ status: 200, outcome: "unknown_payment" });
  });
});

describe("Pay configuration", () => {
  it("is off without the three client settings, and Pay takes QRIS, 12 virtual account banks, three wallets and a card (not GoPay, not cash)", () => {
    expect(payConfigFromEnv({})).toBeNull();
    expect(payConfigFromEnv({ PAY_API_URL: "https://p/v1/", PAY_CLIENT_ID: "a", PAY_CLIENT_SECRET: "b" })).toMatchObject({ baseUrl: "https://p/v1", webhookSecret: null });
    expect(gatewayCanTake("servana_pay", "qris")).toBe(true);
    for (const code of ["va_bca", "va_bni", "va_bri", "va_mandiri", "va_permata", "va_maybank", "va_cimb", "va_bsi", "va_muamalat", "va_bnc", "va_ocbc", "va_danamon", "dana", "ovo", "shopeepay"]) expect(gatewayCanTake("servana_pay", code)).toBe(true);
    expect(gatewayCanTake("servana_pay", "card")).toBe(true);
    for (const code of ["gopay", "cash_at_counter", "va_unknown", "edc_debit"]) expect(gatewayCanTake("servana_pay", code)).toBe(false);
  });
});
