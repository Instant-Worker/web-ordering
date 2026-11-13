import { createHash, createHmac } from "node:crypto";
import { describe, expect, it } from "vitest";
import { PaymentProviderError } from "@/lib/integrations/payment-provider";
import { SingapayPaymentProvider, singapayState } from "@/server/payments/singapay/adapter";
import { SINGAPAY_WEBHOOK_PATH, singapayConfigFromEnv } from "@/server/payments/singapay/config";
import { SingapayNotificationError, parseSingapayNotification, redactSingapayPayload } from "@/server/payments/singapay/notification";
import { dateStamp, tokenSignature, verifyWebhook } from "@/server/payments/singapay/signature";
import type { SingapayHttpRequest, SingapayHttpResponse } from "@/server/payments/singapay/transport";

/* Singapay behind the provider port. Fake keys and a fake transport: no network, no real credentials. Shapes from docs.singapay.id. */
const CREDS = { environment: "sandbox" as const, clientId: "client-test", clientSecret: "secret-test", apiKey: "partner-test", accountId: "01TESTACCOUNT" };
const PAYMENT = "0b8a6f5e-1c2d-4e3f-8a9b-0c1d2e3f4a5b";
const NOW = new Date("2026-11-10T21:00:00Z"); // 04:00 on 11 Nov in Jakarta

const TOKEN: SingapayHttpResponse = { status: 200, body: { status: 200, success: true, data: { access_token: "jwt-1", token_type: "Bearer", expires_in: "3600" } } };
const qris = (extra: Record<string, unknown> = {}): SingapayHttpResponse => ({
  status: 200,
  body: { status: 200, success: true, data: { id: 103, merchant_reff_no: PAYMENT, status: "open", status_computed: "open", qr_data: "000201QR", amount: 45_500, total_amount: 45_500, ...extra } },
});

function provider(answers: SingapayHttpResponse[]) {
  const requests: SingapayHttpRequest[] = [];
  const transport = async (request: SingapayHttpRequest) => {
    requests.push(request);
    return answers.shift() ?? { status: 500, body: null };
  };
  return { requests, singapay: new SingapayPaymentProvider(CREDS, transport, () => NOW) };
}

describe("Singapay token and QRIS charge", () => {
  it("signs the token request for the Jakarta date and sends the Bearer token with the partner id", async () => {
    const { requests, singapay } = provider([TOKEN, qris()]);
    const charge = await singapay.createQrisCharge({ providerPaymentId: PAYMENT, amountRupiah: 45_500, currency: "IDR", expiryMinutes: 15 });
    expect(charge).toEqual({ providerPaymentId: PAYMENT, qrString: "000201QR", providerTransactionId: "103" });
    expect(requests[0].url).toBe("https://sandbox-payment-b2b.singapay.id/api/v1.1/access-token/b2b");
    expect(requests[0].headers["x-signature"]).toBe(tokenSignature("client-test", "secret-test", "20261111"));
    expect(requests[0].headers["x-client-id"]).toBe("client-test");
    expect(requests[0].headers["x-partner-id"]).toBe("partner-test");
    expect(requests[1].url).toBe("https://sandbox-payment-b2b.singapay.id/api/v1.0/qris-dynamic/01TESTACCOUNT/generate-qr");
    expect(requests[1].headers.authorization).toBe("Bearer jwt-1");
    expect(JSON.parse(requests[1].body!)).toEqual({ amount: 45_500, expired_at: "2026-11-10T21:15:00.000Z", merchant_reff_no: PAYMENT });
  });

  it("tries the UTC date when the Jakarta one is refused, and reuses the token afterwards", async () => {
    const { requests, singapay } = provider([{ status: 401, body: null }, TOKEN, qris(), qris({ id: 104 })]);
    await singapay.createQrisCharge({ providerPaymentId: PAYMENT, amountRupiah: 1000, currency: "IDR", expiryMinutes: 5 });
    await singapay.createQrisCharge({ providerPaymentId: PAYMENT, amountRupiah: 1000, currency: "IDR", expiryMinutes: 5 });
    expect(requests[1].headers["x-signature"]).toBe(tokenSignature("client-test", "secret-test", "20261110"));
    expect(requests.filter((r) => r.url.includes("access-token"))).toHaveLength(2);
  });

  it("refuses bad amounts before calling and never retries a QRIS call that failed", async () => {
    const { requests, singapay } = provider([TOKEN, { status: 500, body: null }]);
    await expect(singapay.createQrisCharge({ providerPaymentId: PAYMENT, amountRupiah: 10.5, currency: "IDR", expiryMinutes: 15 })).rejects.toThrow(PaymentProviderError);
    expect(requests).toHaveLength(0);
    const failed = await singapay.createQrisCharge({ providerPaymentId: PAYMENT, amountRupiah: 1000, currency: "IDR", expiryMinutes: 15 }).catch((e: PaymentProviderError) => e);
    expect((failed as PaymentProviderError).retryable).toBe(true);
    expect(requests.filter((r) => r.url.includes("generate-qr"))).toHaveLength(1);
  });

  it("rejects an answer for another payment or without a QR, and takes either environment", async () => {
    await expect(provider([TOKEN, qris({ merchant_reff_no: "other" })]).singapay.createQrisCharge({ providerPaymentId: PAYMENT, amountRupiah: 1000, currency: "IDR", expiryMinutes: 5 })).rejects.toThrow(/another payment/);
    const noQr = await provider([TOKEN, qris({ qr_data: null })]).singapay.createQrisCharge({ providerPaymentId: PAYMENT, amountRupiah: 1000, currency: "IDR", expiryMinutes: 5 }).catch((e: PaymentProviderError) => e);
    expect((noQr as PaymentProviderError).retryable).toBe(false);
    expect(() => new SingapayPaymentProvider({ ...CREDS, environment: "production" }, async () => ({ status: 200, body: null }))).not.toThrow();
    expect(singapayConfigFromEnv({ SINGAPAY_CLIENT_ID: "a", SINGAPAY_CLIENT_SECRET: "b", SINGAPAY_API_KEY: "c", SINGAPAY_ENVIRONMENT: "production" })?.environment).toBe("production");
    expect(() => singapayConfigFromEnv({ SINGAPAY_CLIENT_ID: "a", SINGAPAY_CLIENT_SECRET: "b", SINGAPAY_API_KEY: "c", SINGAPAY_ENVIRONMENT: "live" })).toThrow(/sandbox or production/);
    expect(singapayConfigFromEnv({})).toBeNull();
  });
});

describe("Singapay status", () => {
  it("maps statuses and reads the exact rupiah, from the effective status", async () => {
    const { requests, singapay } = provider([TOKEN, qris({ status: "open", status_computed: "success" })]);
    const status = await singapay.getStatus(PAYMENT, "103");
    expect(requests[1]).toMatchObject({ method: "GET", url: "https://sandbox-payment-b2b.singapay.id/api/v1.0/qris-dynamic/01TESTACCOUNT/inquiry-status/103" });
    expect(status).toMatchObject({ state: "paid", grossAmountRupiah: 45_500, transactionId: "103", rawStatus: "success" });
    expect(["open", "pending", "expired", "canceled", "failed", "refunded", "partially-success"].map(singapayState)).toEqual(["pending", "pending", "expired", "cancelled", "failed", "other", "other"]);
  });

  it("needs the transaction id and never accepts a transaction of another payment", async () => {
    await expect(provider([]).singapay.getStatus(PAYMENT)).rejects.toThrow(/transaction id/);
    await expect(provider([TOKEN, qris({ merchant_reff_no: "other" })]).singapay.getStatus(PAYMENT, "103")).rejects.toThrow(/another payment/);
    expect(await provider([TOKEN, { status: 404, body: null }]).singapay.getStatus(PAYMENT, "103")).toMatchObject({ state: "not_found" });
  });

  it("gets a new token once when the old one is refused", async () => {
    const { requests, singapay } = provider([TOKEN, qris(), { status: 401, body: null }, { ...TOKEN }, qris({ status_computed: "success" })]);
    await singapay.createQrisCharge({ providerPaymentId: PAYMENT, amountRupiah: 45_500, currency: "IDR", expiryMinutes: 5 });
    expect((await singapay.getStatus(PAYMENT, "103")).state).toBe("paid");
    expect(requests.filter((r) => r.url.includes("access-token"))).toHaveLength(2);
  });
});

/** Signs a webhook the way the docs describe, written independently of signature.ts (keys sorted, SHA-256 body, HMAC-SHA512). */
function signed(body: object, key: string, opts: { endpoint?: string; token?: string; timestamp?: number } = {}) {
  const rawBody = JSON.stringify(body);
  const sorted = (v: unknown): unknown => (Array.isArray(v) ? v.map(sorted) : v && typeof v === "object" ? Object.fromEntries(Object.entries(v).sort(([a], [b]) => (a < b ? -1 : 1)).map(([k, x]) => [k, sorted(x)])) : v);
  const timestamp = String(opts.timestamp ?? Math.floor(NOW.getTime() / 1000));
  const token = opts.token ?? "random-token";
  const hash = createHash("sha256").update(JSON.stringify(sorted(body))).digest("hex");
  const signature = createHmac("sha512", key).update(`POST:${opts.endpoint ?? SINGAPAY_WEBHOOK_PATH}:${token}:${hash}:${timestamp}`).digest("hex");
  return { rawBody, endpoint: opts.endpoint ?? SINGAPAY_WEBHOOK_PATH, signature, timestamp, authorization: `Bearer ${token}` };
}

const PAID = {
  status: 200,
  success: true,
  event: "qris-acquirer-transaction",
  timestamp: "26 Dec 2025 13:31:59",
  data: {
    transaction: { id: 42, reff_no: "6601K62BH34X445J046C4W5249E6", merchant_reff_no: PAYMENT, type: "qris", status: "paid", amount: { value: 45_500, currency: "IDR" }, total_amount: { value: 45_500, currency: "IDR" } },
    customer: { id: "01K2", name: "Budi", email: "budi@example.com", phone: "0812" },
    payment: { method: "qris", additional_info: { qr_string: "000201", payment_event_id: 1 } },
  },
};

describe("Singapay webhook signature", () => {
  it("accepts a correctly signed, fresh webhook with either key", () => {
    expect(verifyWebhook({ ...signed(PAID, "hmac-key"), keys: ["hmac-key", "secret-test"] }, NOW)).toBe(true);
    expect(verifyWebhook({ ...signed(PAID, "secret-test"), keys: ["hmac-key", "secret-test"] }, NOW)).toBe(true);
  });

  it("is not fooled by key order in the body", () => {
    const check = signed(PAID, "hmac-key");
    const reordered = JSON.stringify({ data: PAID.data, event: PAID.event, success: PAID.success, status: PAID.status, timestamp: PAID.timestamp });
    expect(verifyWebhook({ ...check, rawBody: reordered, keys: ["hmac-key"] }, NOW)).toBe(true);
  });

  it("rejects a wrong key, a changed body or endpoint, a stale timestamp and malformed headers", () => {
    const check = { ...signed(PAID, "hmac-key"), keys: ["hmac-key"] };
    expect(verifyWebhook({ ...check, keys: ["other-key"] }, NOW)).toBe(false);
    expect(verifyWebhook({ ...check, rawBody: check.rawBody.replace("45500", "1") }, NOW)).toBe(false);
    expect(verifyWebhook({ ...check, endpoint: "/other" }, NOW)).toBe(false);
    expect(verifyWebhook(check, new Date(NOW.getTime() + 6 * 60_000))).toBe(false);
    expect(verifyWebhook({ ...check, signature: "abc" }, NOW)).toBe(false);
    expect(verifyWebhook({ ...check, signature: null }, NOW)).toBe(false);
    expect(verifyWebhook({ ...check, authorization: null }, NOW)).toBe(false);
    expect(verifyWebhook({ ...check, rawBody: "not json" }, NOW)).toBe(false);
    expect(verifyWebhook({ ...check, keys: [] }, NOW)).toBe(false);
  });

  it("reads a millisecond timestamp as milliseconds", () => {
    const check = signed(PAID, "hmac-key", { timestamp: NOW.getTime() });
    expect(verifyWebhook({ ...check, keys: ["hmac-key"] }, NOW)).toBe(true);
    expect(verifyWebhook({ ...check, keys: ["hmac-key"] }, new Date(NOW.getTime() + 6 * 60_000))).toBe(false);
  });

  it("dateStamp follows the zone", () => {
    expect(dateStamp(NOW, "Asia/Jakarta")).toBe("20261111");
    expect(dateStamp(NOW, "UTC")).toBe("20261110");
  });
});

describe("Singapay webhook body", () => {
  it("reads a paid QRIS event and ignores other money-in events", () => {
    expect(parseSingapayNotification(PAID)).toEqual({ kind: "qris_paid", transactionId: "42", reffNo: "6601K62BH34X445J046C4W5249E6", merchantReffNo: PAYMENT, totalAmountRupiah: 45_500 });
    expect(parseSingapayNotification({ ...PAID, data: { ...PAID.data, transaction: { ...PAID.data.transaction, status: "success" } } })).toMatchObject({ kind: "qris_paid" });
    expect(parseSingapayNotification({ event: "va-transaction", data: {} })).toEqual({ kind: "ignored", event: "va-transaction" });
  });

  it("refuses a malformed paid event: no id, not paid, a fraction of a rupiah, another currency", () => {
    const with_ = (patch: Record<string, unknown>) => ({ ...PAID, data: { ...PAID.data, transaction: { ...PAID.data.transaction, ...patch } } });
    for (const bad of [{ id: null }, { status: "open" }, { total_amount: { value: 10.5, currency: "IDR" } }, { total_amount: { value: 1000, currency: "USD" } }]) {
      expect(() => parseSingapayNotification(with_(bad))).toThrow(SingapayNotificationError);
    }
    expect(() => parseSingapayNotification("x")).toThrow(SingapayNotificationError);
  });

  it("redacts the customer and secrets before anything is logged", () => {
    const json = JSON.stringify(redactSingapayPayload(PAID));
    expect(json).not.toContain("budi@example.com");
    expect(json).not.toContain("0812");
    expect(json).toContain(PAYMENT);
  });
});
