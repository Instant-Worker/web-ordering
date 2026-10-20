import { createHash, randomBytes } from "node:crypto";
import { describe, expect, it } from "vitest";
import { PaymentProviderError, type PaymentRequest } from "@/lib/integrations/payment-provider";
import { MidtransPaymentProvider, midtransState } from "@/server/payments/midtrans/adapter";
import { midtransKeyProblem, snapScriptUrl } from "@/server/payments/midtrans/config";
import { methodFromMidtrans, snapPaymentCode } from "@/server/payments/midtrans/methods";
import { parseMidtransGrossAmount, toMidtransGrossAmount, toMidtransItemPrice } from "@/server/payments/midtrans/money";
import { MidtransNotificationError, parseMidtransNotification, redactMidtransPayload } from "@/server/payments/midtrans/notification";
import { midtransSignature, verifyMidtransSignature } from "@/server/payments/midtrans/signature";
import type { MidtransHttpRequest, MidtransHttpResponse } from "@/server/payments/midtrans/transport";
import { gatewayCanTake } from "@/server/payments/providers";
import { SecretsKeyError, decryptSecret, encryptSecret, secretsConfigured } from "@/server/payments/secrets";

/*
 * The Midtrans adapter and its boundary helpers, against a fake transport: no network, no real keys.
 * The key below is made up and has the sandbox shape only.
 */
const SERVER_KEY = "SB-Mid-server-TESTONLY0000000000";
const ORDER_ID = "8d6c7f7e-9a1b-4c2d-8e3f-0a1b2c3d4e5f";

function fakeTransport(answer: (request: MidtransHttpRequest) => MidtransHttpResponse | Promise<MidtransHttpResponse>) {
  const calls: MidtransHttpRequest[] = [];
  const transport = async (request: MidtransHttpRequest) => {
    calls.push(request);
    return answer(request);
  };
  return { calls, transport };
}

const request = (overrides: Partial<PaymentRequest> = {}): PaymentRequest => ({
  providerPaymentId: ORDER_ID,
  amountRupiah: 52_800,
  currency: "IDR",
  items: [
    { id: "dish-kopi", name: "Kopi Susu Gula Aren", unitPriceRupiah: 24_000, qty: 2 },
    { id: "charge-2", name: "PB1 10%", unitPriceRupiah: 4_800, qty: 1 },
  ],
  methods: ["qris", "va_bca", "dana"],
  expiryMinutes: 15,
  finishUrl: "https://order.example.test/order/nostro-cafe/status/abc",
  customer: { firstName: "Sari", phone: null },
  ...overrides,
});

describe("rupiah at the Midtrans boundary", () => {
  it("sends integer rupiah as gross_amount and refuses anything else", () => {
    expect(toMidtransGrossAmount(52_800)).toBe(52_800);
    for (const bad of [0, -1, 12.5, Number.NaN, Number.MAX_SAFE_INTEGER + 2]) {
      expect(() => toMidtransGrossAmount(bad)).toThrow(PaymentProviderError);
    }
    expect(toMidtransItemPrice(-40)).toBe(-40);
    expect(() => toMidtransItemPrice(0.5)).toThrow(PaymentProviderError);
  });

  it("reads Midtrans's decimal string without a float and refuses a fraction of a rupiah", () => {
    expect(parseMidtransGrossAmount("52800.00")).toBe(52_800);
    expect(parseMidtransGrossAmount("52800")).toBe(52_800);
    expect(parseMidtransGrossAmount("52800.0")).toBe(52_800);
    expect(parseMidtransGrossAmount(52_800)).toBe(52_800);
    for (const bad of ["52800.50", "52800.001", "5.28e4", "-52800.00", "", "abc", null, undefined, 52_800.5, "52,800.00"]) {
      expect(parseMidtransGrossAmount(bad)).toBeNull();
    }
  });
});

describe("notification signature", () => {
  const expected = createHash("sha512").update(`${ORDER_ID}20052800.00${SERVER_KEY}`).digest("hex");

  it("is SHA-512 of order id, status code, gross amount and the server key", () => {
    expect(midtransSignature(ORDER_ID, "200", "52800.00", SERVER_KEY)).toBe(expected);
  });

  it("accepts a signature made with the merchant's key", () => {
    expect(verifyMidtransSignature({ orderId: ORDER_ID, statusCode: "200", grossAmount: "52800.00", signatureKey: expected }, SERVER_KEY)).toBe(true);
    expect(verifyMidtransSignature({ orderId: ORDER_ID, statusCode: "200", grossAmount: "52800.00", signatureKey: expected.toUpperCase() }, SERVER_KEY)).toBe(true);
  });

  it("refuses a changed amount, status, order, another key, or a malformed signature", () => {
    const good = { orderId: ORDER_ID, statusCode: "200", grossAmount: "52800.00", signatureKey: expected };
    expect(verifyMidtransSignature({ ...good, grossAmount: "1000.00" }, SERVER_KEY)).toBe(false);
    // The same amount written another way is a different string, so a different signature.
    expect(verifyMidtransSignature({ ...good, grossAmount: "52800" }, SERVER_KEY)).toBe(false);
    expect(verifyMidtransSignature({ ...good, statusCode: "201" }, SERVER_KEY)).toBe(false);
    expect(verifyMidtransSignature({ ...good, orderId: "another-order" }, SERVER_KEY)).toBe(false);
    expect(verifyMidtransSignature(good, "SB-Mid-server-SOMEONEELSE000000")).toBe(false);
    expect(verifyMidtransSignature({ ...good, signatureKey: "not-hex" }, SERVER_KEY)).toBe(false);
    expect(verifyMidtransSignature({ ...good, signatureKey: expected.slice(0, 64) }, SERVER_KEY)).toBe(false);
    expect(verifyMidtransSignature(good, "")).toBe(false);
  });
});

describe("Midtrans status mapping", () => {
  it.each([
    ["settlement", null, "paid"],
    ["capture", "accept", "paid"],
    // No fraud verdict on a capture is not an accepted one: a person looks at it.
    ["capture", null, "review"],
    ["capture", "challenge", "review"],
    ["capture", "deny", "failed"],
    ["pending", null, "pending"],
    ["authorize", null, "pending"],
    ["deny", null, "failed"],
    ["failure", null, "failed"],
    ["cancel", null, "cancelled"],
    ["expire", null, "expired"],
    ["refund", null, "other"],
    ["partial_refund", null, "other"],
    [null, null, "other"],
  ] as const)("%s with fraud status %s is %s", (status, fraud, state) => {
    expect(midtransState(status, fraud)).toBe(state);
  });

  it("maps Servana methods to Snap rails and back", () => {
    expect(snapPaymentCode("qris")).toBe("other_qris");
    expect(snapPaymentCode("va_mandiri")).toBe("echannel");
    // No Snap code confirmed for these (ADR-034).
    expect(snapPaymentCode("dana")).toBeNull();
    expect(snapPaymentCode("ovo")).toBeNull();
    expect(snapPaymentCode("cash_at_counter")).toBeNull();
    // Cards stay off until a merchant approves them, so the gateway never takes or offers them yet.
    expect(snapPaymentCode("card")).toBeNull();
    expect(gatewayCanTake("midtrans", "card")).toBe(false);
    expect(gatewayCanTake("midtrans", "edc_debit")).toBe(false);
    expect(gatewayCanTake("midtrans", "qris")).toBe(true);
    expect(gatewayCanTake("xendit", "qris")).toBe(false);
    expect(methodFromMidtrans({ payment_type: "qris" })).toBe("qris");
    expect(methodFromMidtrans({ payment_type: "bank_transfer", va_numbers: [{ bank: "bca", va_number: "123" }] })).toBe("va_bca");
    expect(methodFromMidtrans({ payment_type: "bank_transfer", permata_va_number: "8562" })).toBe("va_permata");
    expect(methodFromMidtrans({ payment_type: "echannel" })).toBe("va_mandiri");
    expect(methodFromMidtrans({ payment_type: "something_new" })).toBeNull();
  });
});

describe("Midtrans Snap adapter", () => {
  it("creates a Snap transaction on the sandbox host with Basic auth, integer rupiah and only the chosen rails", async () => {
    const { calls, transport } = fakeTransport(() => ({ status: 201, body: { token: "snap-token-1", redirect_url: "https://app.sandbox.midtrans.com/snap/v4/redirection/snap-token-1" } }));
    const provider = new MidtransPaymentProvider({ environment: "sandbox", serverKey: SERVER_KEY }, transport);
    const session = await provider.createCheckout(request());

    expect(session).toEqual({ providerPaymentId: ORDER_ID, token: "snap-token-1", redirectUrl: "https://app.sandbox.midtrans.com/snap/v4/redirection/snap-token-1" });
    expect(calls).toHaveLength(1);
    expect(calls[0].method).toBe("POST");
    expect(calls[0].url).toBe("https://app.sandbox.midtrans.com/snap/v1/transactions");
    expect(calls[0].headers.authorization).toBe(`Basic ${Buffer.from(`${SERVER_KEY}:`).toString("base64")}`);
    expect(calls[0].headers["idempotency-key"]).toBe(ORDER_ID);
    const body = JSON.parse(calls[0].body!);
    expect(body.transaction_details).toEqual({ order_id: ORDER_ID, gross_amount: 52_800 });
    expect(Number.isInteger(body.transaction_details.gross_amount)).toBe(true);
    expect(body.enabled_payments).toEqual(["other_qris", "bca_va"]);
    expect(body.expiry).toEqual({ unit: "minutes", duration: 15 });
    expect(body.callbacks).toEqual({ finish: "https://order.example.test/order/nostro-cafe/status/abc" });
    expect(body.item_details).toEqual([
      { id: "dish-kopi", name: "Kopi Susu Gula Aren", price: 24_000, quantity: 2 },
      { id: "charge-2", name: "PB1 10%", price: 4_800, quantity: 1 },
    ]);
    // The key is only ever in the auth header.
    expect(calls[0].body).not.toContain(SERVER_KEY);
  });

  it("uses the production hosts for a production account", async () => {
    const { calls, transport } = fakeTransport((req) =>
      req.method === "POST"
        ? { status: 201, body: { token: "t", redirect_url: "https://app.midtrans.com/snap/v4/redirection/t" } }
        : { status: 200, body: { status_code: "404", status_message: "Transaction doesn't exist." } },
    );
    const provider = new MidtransPaymentProvider({ environment: "production", serverKey: "Mid-server-TESTONLY0000000000" }, transport);
    await provider.createCheckout(request());
    await provider.getStatus(ORDER_ID);
    expect(calls.map((c) => c.url)).toEqual(["https://app.midtrans.com/snap/v1/transactions", `https://api.midtrans.com/v2/${ORDER_ID}/status`]);
    expect(snapScriptUrl("production")).toBe("https://app.midtrans.com/snap/snap.js");
    expect(snapScriptUrl("sandbox")).toBe("https://app.sandbox.midtrans.com/snap/snap.js");
  });

  it("sends one summary line when the lines do not add up to the total", async () => {
    const { calls, transport } = fakeTransport(() => ({ status: 201, body: { token: "t", redirect_url: "https://app.sandbox.midtrans.com/r/t" } }));
    const provider = new MidtransPaymentProvider({ environment: "sandbox", serverKey: SERVER_KEY }, transport);
    await provider.createCheckout(request({ amountRupiah: 52_900 }));
    expect(JSON.parse(calls[0].body!).item_details).toEqual([{ id: ORDER_ID, name: "Pesanan", price: 52_900, quantity: 1 }]);
  });

  it("refuses bad amounts and methods Midtrans cannot take before calling it", async () => {
    const { calls, transport } = fakeTransport(() => ({ status: 201, body: {} }));
    const provider = new MidtransPaymentProvider({ environment: "sandbox", serverKey: SERVER_KEY }, transport);
    await expect(provider.createCheckout(request({ amountRupiah: 52_800.5 }))).rejects.toThrow("positive integer rupiah");
    await expect(provider.createCheckout(request({ methods: ["dana", "ovo"] }))).rejects.toThrow("none of the chosen methods");
    expect(calls).toHaveLength(0);
  });

  it("says whether a failed call may be retried", async () => {
    const failing = (status: number) =>
      new MidtransPaymentProvider({ environment: "sandbox", serverKey: SERVER_KEY }, fakeTransport(() => ({ status, body: { error_messages: ["Access denied"] } })).transport);
    await expect(failing(401).createCheckout(request())).rejects.toMatchObject({ retryable: false, message: expect.stringContaining("Access denied") });
    await expect(failing(503).createCheckout(request())).rejects.toMatchObject({ retryable: true });
    await expect(failing(429).createCheckout(request())).rejects.toMatchObject({ retryable: true });
    const offline = new MidtransPaymentProvider({ environment: "sandbox", serverKey: SERVER_KEY }, async () => {
      throw new Error("socket hang up");
    });
    await expect(offline.createCheckout(request())).rejects.toMatchObject({ retryable: true });
    const noToken = new MidtransPaymentProvider({ environment: "sandbox", serverKey: SERVER_KEY }, fakeTransport(() => ({ status: 201, body: {} })).transport);
    await expect(noToken.createCheckout(request())).rejects.toThrow("without a token");
  });

  it("reads a settled transaction from the status API", async () => {
    const { calls, transport } = fakeTransport(() => ({
      status: 200,
      body: {
        status_code: "200",
        order_id: ORDER_ID,
        transaction_id: "tx-1",
        transaction_status: "settlement",
        gross_amount: "52800.00",
        payment_type: "bank_transfer",
        va_numbers: [{ bank: "bca", va_number: "12345" }],
        signature_key: "ignored",
      },
    }));
    const provider = new MidtransPaymentProvider({ environment: "sandbox", serverKey: SERVER_KEY }, transport);
    expect(await provider.getStatus(ORDER_ID)).toEqual({
      providerPaymentId: ORDER_ID,
      state: "paid",
      transactionId: "tx-1",
      grossAmountRupiah: 52_800,
      methodCode: "va_bca",
      paymentType: "bank_transfer",
      rawStatus: "settlement",
      fraudStatus: null,
    });
    expect(calls[0]).toMatchObject({ method: "GET", url: `https://api.sandbox.midtrans.com/v2/${ORDER_ID}/status` });
  });

  it("treats an unknown order as not found, and refuses a status for another order", async () => {
    const notFound = new MidtransPaymentProvider({ environment: "sandbox", serverKey: SERVER_KEY }, fakeTransport(() => ({ status: 404, body: null })).transport);
    expect((await notFound.getStatus(ORDER_ID)).state).toBe("not_found");
    const other = new MidtransPaymentProvider(
      { environment: "sandbox", serverKey: SERVER_KEY },
      fakeTransport(() => ({ status: 200, body: { status_code: "200", order_id: "someone-else", transaction_status: "settlement", gross_amount: "52800.00" } })).transport,
    );
    await expect(other.getStatus(ORDER_ID)).rejects.toMatchObject({ retryable: false });
    const denied = new MidtransPaymentProvider({ environment: "sandbox", serverKey: SERVER_KEY }, fakeTransport(() => ({ status: 200, body: { status_code: "401" } })).transport);
    await expect(denied.getStatus(ORDER_ID)).rejects.toMatchObject({ retryable: false });
  });
});

describe("Midtrans refund for a late payment (#489, ADR-074)", () => {
  const REFUND_KEY = "5b1f0c1e-2d3a-4b5c-8d9e-0f1a2b3c4d5e";
  const refundRequest = { providerPaymentId: ORDER_ID, amountRupiah: 52_800, reason: "Pesanan sudah berakhir", idempotencyKey: REFUND_KEY };
  const statusOf = (transactionStatus: string, extra: Record<string, unknown> = {}) => ({
    status: 200,
    body: { status_code: "200", order_id: ORDER_ID, transaction_id: "tx-1", transaction_status: transactionStatus, gross_amount: "52800.00", payment_type: "qris", ...extra },
  });
  /** Answers the status first, then the refund or cancel call. */
  const midtrans = (status: MidtransHttpResponse, action: MidtransHttpResponse) =>
    fakeTransport((request) => (request.method === "GET" ? status : action));

  it("refunds a settled payment with the refund key as idempotency key, in integer rupiah, and keeps the answer without secrets", async () => {
    const { calls, transport } = midtrans(statusOf("settlement"), {
      status: 200,
      body: { status_code: "200", status_message: "Success, refund request is approved", order_id: ORDER_ID, transaction_status: "refund", refund_amount: "52800.00", refund_key: REFUND_KEY, refund_chargeback_id: 7788, signature_key: "s3cr3t" },
    });
    const provider = new MidtransPaymentProvider({ environment: "sandbox", serverKey: SERVER_KEY }, transport);
    const result = await provider.refund(refundRequest);
    expect(result).toMatchObject({ outcome: "refunded", providerRef: "7788" });
    const post = calls.find((call) => call.method === "POST")!;
    expect(post.url).toBe(`https://api.sandbox.midtrans.com/v2/${ORDER_ID}/refund`);
    expect(post.headers["idempotency-key"]).toBe(REFUND_KEY);
    expect(JSON.parse(post.body!)).toEqual({ refund_key: REFUND_KEY, amount: 52_800, reason: "Pesanan sudah berakhir" });
    expect(JSON.stringify(result.raw)).not.toContain("s3cr3t");
    expect(JSON.stringify(result.raw)).not.toContain(SERVER_KEY);
  });

  it("cancels a card payment still captured, instead of refunding it", async () => {
    const { calls, transport } = midtrans(statusOf("capture", { fraud_status: "accept", payment_type: "credit_card" }), {
      status: 200,
      body: { status_code: "200", order_id: ORDER_ID, transaction_id: "tx-1", transaction_status: "cancel" },
    });
    const provider = new MidtransPaymentProvider({ environment: "sandbox", serverKey: SERVER_KEY }, transport);
    expect(await provider.refund(refundRequest)).toMatchObject({ outcome: "cancelled", providerRef: "tx-1" });
    expect(calls.find((call) => call.method === "POST")!.url).toBe(`https://api.sandbox.midtrans.com/v2/${ORDER_ID}/cancel`);
  });

  it("keeps the transaction id as the reference of a cancel whose answer leaves it out (review 5589574096 of #536)", async () => {
    const { transport } = midtrans(statusOf("capture", { fraud_status: "accept", payment_type: "credit_card" }), {
      status: 200,
      body: { status_code: "200", order_id: ORDER_ID, transaction_status: "cancel" },
    });
    const provider = new MidtransPaymentProvider({ environment: "sandbox", serverKey: SERVER_KEY }, transport);
    expect(await provider.refund(refundRequest)).toMatchObject({ outcome: "cancelled", providerRef: "tx-1" });
  });

  it("answers refused, with Midtrans's message, when the method or account cannot refund", async () => {
    const { transport } = midtrans(statusOf("settlement", { payment_type: "bank_transfer" }), {
      status: 200,
      body: { status_code: "412", status_message: "Merchant cannot modify the status of the transaction", order_id: ORDER_ID },
    });
    const provider = new MidtransPaymentProvider({ environment: "sandbox", serverKey: SERVER_KEY }, transport);
    expect(await provider.refund(refundRequest)).toMatchObject({ outcome: "refused", providerRef: null, message: "Merchant cannot modify the status of the transaction" });
  });

  it("throws a retryable error when Midtrans does not answer or fails on its side, and refuses a bad amount before calling", async () => {
    const down = new MidtransPaymentProvider({ environment: "sandbox", serverKey: SERVER_KEY }, midtrans(statusOf("settlement"), { status: 503, body: null }).transport);
    await expect(down.refund(refundRequest)).rejects.toMatchObject({ retryable: true });
    const { calls, transport } = fakeTransport(() => statusOf("settlement"));
    const provider = new MidtransPaymentProvider({ environment: "sandbox", serverKey: SERVER_KEY }, transport);
    await expect(provider.refund({ ...refundRequest, amountRupiah: 0 })).rejects.toBeInstanceOf(PaymentProviderError);
    expect(calls).toEqual([]);
  });
});

describe("Midtrans notifications", () => {
  const body = {
    order_id: ORDER_ID,
    status_code: "200",
    gross_amount: "52800.00",
    signature_key: "a".repeat(128),
    transaction_status: "settlement",
    transaction_id: "tx-1",
    payment_type: "qris",
    fraud_status: "accept",
  };

  it("reads the fields it needs and refuses a notification without them", () => {
    expect(parseMidtransNotification(body)).toEqual({
      orderId: ORDER_ID,
      statusCode: "200",
      grossAmount: "52800.00",
      signatureKey: "a".repeat(128),
      transactionStatus: "settlement",
      transactionId: "tx-1",
      fraudStatus: "accept",
    });
    for (const field of ["order_id", "status_code", "gross_amount", "signature_key", "transaction_status"]) {
      expect(() => parseMidtransNotification({ ...body, [field]: undefined })).toThrow(MidtransNotificationError);
    }
    expect(() => parseMidtransNotification({ ...body, gross_amount: 52800 })).toThrow(MidtransNotificationError);
    expect(() => parseMidtransNotification([body])).toThrow(MidtransNotificationError);
  });

  it("keeps the event for audit without its signature", () => {
    const stored = redactMidtransPayload({ ...body, nested: { server_key: SERVER_KEY, token: "x" } }) as Record<string, unknown>;
    expect(stored.signature_key).toBe("[redacted]");
    expect(JSON.stringify(stored)).not.toContain(SERVER_KEY);
    expect(stored).toMatchObject({ order_id: ORDER_ID, gross_amount: "52800.00", transaction_status: "settlement" });
  });
});

describe("gateway secrets at rest", () => {
  const env = { PAYMENT_SECRETS_KEY: randomBytes(32).toString("base64") };

  it("encrypts a server key so only its own integration can read it back", () => {
    const stored = encryptSecret(SERVER_KEY, "integration-a", env);
    expect(stored).not.toContain(SERVER_KEY);
    expect(stored.startsWith("v1.")).toBe(true);
    expect(decryptSecret(stored, "integration-a", env)).toBe(SERVER_KEY);
    // Each encryption is different, and a copy moved to another integration does not open.
    expect(encryptSecret(SERVER_KEY, "integration-a", env)).not.toBe(stored);
    expect(() => decryptSecret(stored, "integration-b", env)).toThrow(SecretsKeyError);
    expect(() => decryptSecret(stored, "integration-a", { PAYMENT_SECRETS_KEY: randomBytes(32).toString("base64") })).toThrow(SecretsKeyError);
  });

  it("needs a 32-byte key", () => {
    expect(secretsConfigured(env)).toBe(true);
    expect(secretsConfigured({})).toBe(false);
    expect(secretsConfigured({ PAYMENT_SECRETS_KEY: randomBytes(16).toString("base64") })).toBe(false);
    expect(() => encryptSecret(SERVER_KEY, "x", {})).toThrow(SecretsKeyError);
  });
});

describe("Midtrans key checks in Studio", () => {
  it("accepts keys of the chosen mode and names the mistake otherwise", () => {
    expect(midtransKeyProblem("server", SERVER_KEY, "sandbox")).toBeNull();
    expect(midtransKeyProblem("client", "Mid-client-TESTONLY00000", "production")).toBeNull();
    expect(midtransKeyProblem("server", SERVER_KEY, "production")).toContain("sandbox");
    expect(midtransKeyProblem("server", "SB-Mid-client-TESTONLY0000", "sandbox")).toContain("SB-Mid-server-");
    expect(midtransKeyProblem("client", "not a key", "sandbox")).toContain("tidak valid");
  });
});
