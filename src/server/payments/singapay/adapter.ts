import {
  PaymentProviderError,
  assertRupiah,
  type CheckoutSession,
  type PaymentProvider,
  type PaymentRequest,
  type ProviderPaymentState,
  type ProviderPaymentStatus,
  type QrisCharge,
  type QrisChargeRequest,
} from "@/lib/integrations/payment-provider";
import { SINGAPAY_HOSTS, type SingapayConfig } from "./config";
import { dateStamp, tokenSignature } from "./signature";
import type { SingapayHttpResponse, SingapayTransport } from "./transport";

/*
 * Singapay behind the provider-neutral PaymentProvider (ADR-034), sandbox only for now. The only
 * module that knows Singapay's request and response shapes, taken from https://docs.singapay.id and
 * its OpenAPI file (merchant-api.json), read 10 Nov 2026:
 * - POST /api/v1.1/access-token/b2b with X-CLIENT-ID, X-PARTNER-ID (the API key) and X-Signature
 *   answers `data.access_token` (a Bearer JWT) and `data.expires_in` seconds; the signature is for the
 *   server's current date, so a call right after midnight retries with the other time zone's date;
 * - every other call sends `Authorization: Bearer` and `X-PARTNER-ID`, and the caller's IP must be
 *   registered in the Singapay dashboard (a 403 "IP address is not registered" otherwise);
 * - POST /api/v1.0/qris-dynamic/{account}/generate-qr takes `amount`, `expired_at` and `merchant_reff_no`
 *   and answers a transaction with a numeric `id`, `qr_data` and `status`. It is NOT idempotent: the
 *   same call twice makes two QR codes, so a failed call is never retried here (the caller looks the
 *   charge up first). `merchant_reff_no` is our payment id and comes back in the webhook;
 * - GET /api/v1.0/qris-dynamic/{account}/inquiry-status/{id} answers the same transaction, and
 *   `status_computed` is the effective status.
 * Not done yet: payment link (createCheckout), virtual account, e-wallet, cancel and refund.
 */

export interface SingapayCredentials extends Pick<SingapayConfig, "clientId" | "clientSecret" | "apiKey" | "accountId"> {
  environment: "sandbox";
}

/** Singapay's QRIS statuses, mapped to the contract's states. Money moves only on "success". */
export function singapayState(status: string | null): ProviderPaymentState {
  switch (status) {
    case "success":
      return "paid";
    case "open":
    case "pending":
      return "pending";
    case "expired":
      return "expired";
    case "canceled":
      return "cancelled";
    case "failed":
      return "failed";
    default:
      // partially-success, refunds and reversals are not acted on by this contract.
      return "other";
  }
}

const text = (value: unknown): string | null => (typeof value === "string" && value.trim() ? value.trim() : null);

function failure(response: SingapayHttpResponse, what: string): PaymentProviderError {
  const error = ((response.body ?? {}) as Record<string, unknown>).error as Record<string, unknown> | undefined;
  const message = text(error?.message);
  const retryable = response.status >= 500 || response.status === 408 || response.status === 429;
  return new PaymentProviderError(`Singapay ${what} answered ${response.status}${message ? `: ${message.slice(0, 200)}` : ""}`, retryable, { status: response.status });
}

export class SingapayPaymentProvider implements PaymentProvider {
  readonly provider = "singapay";
  private token: { value: string; expiresAt: number } | null = null;

  constructor(
    private readonly credentials: SingapayCredentials,
    private readonly transport: SingapayTransport,
    private readonly clock: () => Date = () => new Date(),
  ) {
    if (credentials.environment !== "sandbox") throw new PaymentProviderError("Singapay is sandbox only until the gateway is approved for production", false);
    if (!credentials.clientId || !credentials.clientSecret || !credentials.apiKey) throw new PaymentProviderError("Singapay credentials are missing", false);
  }

  private get host() {
    return SINGAPAY_HOSTS[this.credentials.environment];
  }

  private async send(request: Parameters<SingapayTransport>[0], what: string): Promise<SingapayHttpResponse> {
    try {
      return await this.transport(request);
    } catch (error) {
      throw new PaymentProviderError(`Singapay ${what} did not answer: ${(error as Error).message}`, true);
    }
  }

  private async accessToken(): Promise<string> {
    const now = this.clock();
    if (this.token && this.token.expiresAt > now.getTime() + 60_000) return this.token.value;
    const { clientId, clientSecret, apiKey } = this.credentials;
    let response: SingapayHttpResponse | null = null;
    // The signature covers the server's date, which the docs do not give a zone for: Jakarta first, then UTC.
    for (const zone of ["Asia/Jakarta", "UTC"] as const) {
      response = await this.send(
        {
          method: "POST",
          url: `${this.host}/api/v1.1/access-token/b2b`,
          headers: {
            accept: "application/json",
            "content-type": "application/json",
            "x-partner-id": apiKey,
            "x-client-id": clientId,
            "x-signature": tokenSignature(clientId, clientSecret, dateStamp(now, zone)),
          },
          body: JSON.stringify({ grant_type: "client_credentials" }),
        },
        "token",
      );
      if (response.status !== 401) break;
      if (dateStamp(now, "Asia/Jakarta") === dateStamp(now, "UTC")) break;
    }
    if (!response || response.status !== 200) throw failure(response ?? { status: 502, body: null }, "token");
    const data = ((response.body ?? {}) as Record<string, unknown>).data as Record<string, unknown> | undefined;
    const value = text(data?.access_token);
    if (!value) throw new PaymentProviderError("Singapay token answered without an access token", true);
    const seconds = Number(data?.expires_in);
    this.token = { value, expiresAt: now.getTime() + (Number.isFinite(seconds) && seconds > 0 ? seconds : 3600) * 1000 };
    return value;
  }

  private async call(method: "GET" | "POST", path: string, what: string, body?: unknown): Promise<SingapayHttpResponse> {
    const request = async () =>
      this.send(
        {
          method,
          url: `${this.host}${path}`,
          headers: {
            accept: "application/json",
            "content-type": "application/json",
            authorization: `Bearer ${await this.accessToken()}`,
            "x-partner-id": this.credentials.apiKey,
          },
          body: body === undefined ? undefined : JSON.stringify(body),
        },
        what,
      );
    const response = await request();
    // An expired or revoked token: get a new one and ask again. Safe for a read; a POST that was refused for its token did nothing.
    if (response.status === 401 && this.token) {
      this.token = null;
      return request();
    }
    return response;
  }

  private account(): string {
    if (!this.credentials.accountId) throw new PaymentProviderError("SINGAPAY_ACCOUNT_ID is not set", false);
    return encodeURIComponent(this.credentials.accountId);
  }

  async createCheckout(input: PaymentRequest): Promise<CheckoutSession> {
    throw new PaymentProviderError(`Singapay payment page is not built yet (payment ${input.providerPaymentId}); only QRIS is`, false);
  }

  async createQrisCharge(input: QrisChargeRequest): Promise<QrisCharge> {
    assertRupiah(input.amountRupiah);
    if (input.currency !== "IDR") throw new PaymentProviderError("Singapay QRIS is charged in IDR only", false);
    if (!Number.isInteger(input.expiryMinutes) || input.expiryMinutes <= 0) throw new PaymentProviderError("expiry must be whole minutes", false);
    const expiredAt = new Date(this.clock().getTime() + input.expiryMinutes * 60_000).toISOString();
    const response = await this.call("POST", `/api/v1.0/qris-dynamic/${this.account()}/generate-qr`, "QRIS charge", {
      amount: input.amountRupiah,
      expired_at: expiredAt,
      merchant_reff_no: input.providerPaymentId,
    });
    if (response.status !== 200 && response.status !== 201) throw failure(response, "QRIS charge");
    const data = ((response.body ?? {}) as Record<string, unknown>).data as Record<string, unknown> | undefined;
    const qrString = text(data?.qr_data);
    const id = data?.id;
    if (text(data?.merchant_reff_no) !== input.providerPaymentId) throw new PaymentProviderError("Singapay QRIS charge answered for another payment", false);
    // A QR was probably made but its answer is unusable: not retryable here, since a retry would make a second QR.
    if (!qrString || (typeof id !== "number" && typeof id !== "string")) throw new PaymentProviderError("Singapay QRIS charge answered without a QR or an id", false, { status: response.status });
    return { providerPaymentId: input.providerPaymentId, qrString, providerTransactionId: String(id) };
  }

  async getStatus(providerPaymentId: string, providerTransactionId?: string | null): Promise<ProviderPaymentStatus> {
    if (!providerTransactionId || !/^\d{1,18}$/.test(providerTransactionId)) {
      throw new PaymentProviderError("Singapay status needs the transaction id returned when the QR was made", false);
    }
    const response = await this.call("GET", `/api/v1.0/qris-dynamic/${this.account()}/inquiry-status/${providerTransactionId}`, "status");
    const empty = { providerPaymentId, transactionId: null, grossAmountRupiah: null, methodCode: null, paymentType: null, rawStatus: null, fraudStatus: null };
    if (response.status === 404) return { ...empty, state: "not_found" };
    if (response.status !== 200) throw failure(response, "status");
    const data = ((response.body ?? {}) as Record<string, unknown>).data as Record<string, unknown> | undefined;
    if (!data || String(data.id) !== providerTransactionId) throw new PaymentProviderError("Singapay status answered for another transaction", false);
    // Never take a status for another of our payments: the reference we sent comes back on the transaction.
    if (text(data.merchant_reff_no) !== providerPaymentId) throw new PaymentProviderError("Singapay status answered for another payment", false);
    const rawStatus = text(data.status_computed) ?? text(data.status);
    const amount = typeof data.total_amount === "number" && Number.isSafeInteger(data.total_amount) ? data.total_amount : null;
    return { ...empty, state: singapayState(rawStatus), transactionId: providerTransactionId, grossAmountRupiah: amount, methodCode: "qris", paymentType: "qris", rawStatus };
  }
}
