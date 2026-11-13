import { ProviderError, type ChargeSnapshot, type ChargeState, type ProviderAdapter, type ProviderConfig } from "../../adapter.ts";
import { dateStamp, tokenSignature } from "./signature.ts";
import type { SingapayHttpResponse, SingapayTransport } from "./transport.ts";

/*
 * Singapay QRIS behind Pay's ProviderAdapter. Ported from
 * src/server/payments/singapay/ (web-ordering, #1202); the request and response shapes are from
 * https://docs.singapay.id and its OpenAPI file, read 10 Nov 2026:
 * - POST /api/v1.1/access-token/b2b with X-CLIENT-ID, X-PARTNER-ID (the API key) and X-Signature answers a
 *   Bearer token; the signature covers the server's date, so Jakarta's date is tried first, then UTC;
 * - every other call sends `Authorization: Bearer` and `X-PARTNER-ID`, and the caller's IP must be registered
 *   in the Singapay dashboard (403 "IP address is not registered" otherwise);
 * - POST /api/v1.0/qris-dynamic/{account}/generate-qr takes `amount`, `expired_at` and `merchant_reff_no` and
 *   answers a transaction with a numeric `id` and `qr_data`. It is NOT idempotent, so a failed call is never
 *   retried here; `merchant_reff_no` is our provider_ref and comes back in the webhook;
 * - GET /api/v1.0/qris-dynamic/{account}/inquiry-status/{id} answers the transaction; `status_computed` wins.
 * Not done: virtual account, e-wallet, payment link, cancel, refund (a refund goes to the manual queue).
 */

export const SINGAPAY_HOSTS = { sandbox: "https://sandbox-payment-b2b.singapay.id", production: "https://payment-b2b.singapay.id" } as const;

export type SingapayEnvironment = keyof typeof SINGAPAY_HOSTS;

export interface SingapayCredentials {
  /** Which Singapay host every call goes to. */
  environment: SingapayEnvironment;
  clientId: string;
  clientSecret: string;
  /** Sent as X-PARTNER-ID. */
  apiKey: string;
  /** The dashboard's "HMAC Validation Key". The docs say webhooks use the client secret, so both are accepted. */
  hmacKey: string | null;
  /** The receiving account, used when a merchant's provider config does not name one. */
  accountId: string | null;
}

const text = (value: string | undefined) => (value?.trim() ? value.trim() : null);

/** The credentials, or null when Singapay is not set up here (the default). Only ever read from the environment. */
export function singapayCredentialsFromEnv(env: Record<string, string | undefined> = process.env): SingapayCredentials | null {
  const clientId = text(env.SINGAPAY_CLIENT_ID);
  const clientSecret = text(env.SINGAPAY_CLIENT_SECRET);
  const apiKey = text(env.SINGAPAY_API_KEY);
  if (!clientId || !clientSecret || !apiKey) return null;
  const environment = text(env.SINGAPAY_ENVIRONMENT) ?? "sandbox";
  if (!Object.hasOwn(SINGAPAY_HOSTS, environment)) throw new Error(`Singapay environment must be sandbox or production, not "${environment}"`);
  return { environment: environment as SingapayEnvironment, clientId, clientSecret, apiKey, hmacKey: text(env.SINGAPAY_HMAC_KEY), accountId: text(env.SINGAPAY_ACCOUNT_ID) };
}

/** Singapay's QRIS statuses as Pay's charge states. Money moves only on "success"; anything unknown stays pending. */
export function singapayState(status: string | null): ChargeState {
  switch (status) {
    case "success":
    case "paid":
      return "paid";
    case "expired":
      return "expired";
    case "canceled":
      return "cancelled";
    case "failed":
      return "failed";
    default:
      return "pending";
  }
}

const str = (value: unknown): string | null => (typeof value === "string" && value.trim() ? value.trim() : null);
const dataOf = (response: SingapayHttpResponse) => ((response.body ?? {}) as Record<string, unknown>).data as Record<string, unknown> | undefined;

function failure(response: SingapayHttpResponse, what: string): ProviderError {
  const error = ((response.body ?? {}) as Record<string, unknown>).error as Record<string, unknown> | undefined;
  const message = str(error?.message);
  const retryable = response.status >= 500 || response.status === 408 || response.status === 429;
  return new ProviderError(`Singapay ${what} answered ${response.status}${message ? `: ${message.slice(0, 200)}` : ""}`, retryable);
}

/** The host comes from the merchant's provider config row; the credentials decide which environment this deployment may serve. */
export function createSingapayAdapter(opts: { credentials: SingapayCredentials; transport: SingapayTransport; clock?: () => Date }): ProviderAdapter {
  const { credentials, transport } = opts;
  const clock = opts.clock ?? (() => new Date());
  if (!credentials.clientId || !credentials.clientSecret || !credentials.apiKey) throw new Error("Singapay credentials are missing");
  let token: { value: string; expiresAt: number } | null = null;

  const send = async (request: Parameters<SingapayTransport>[0], what: string) => {
    try {
      return await transport(request);
    } catch (error) {
      throw new ProviderError(`Singapay ${what} did not answer: ${(error as Error).message}`, true);
    }
  };

  /** The host the merchant's config row asks for; refuses when this deployment holds the other environment's credentials. */
  const hostFor = (cfg: ProviderConfig) => {
    const wanted = cfg.environment === "live" ? "production" : "sandbox";
    if (wanted !== credentials.environment)
      throw new ProviderError(`This Pay deployment holds ${credentials.environment} Singapay credentials, so it cannot charge a ${cfg.environment} merchant`, false);
    return SINGAPAY_HOSTS[wanted];
  };

  async function accessToken(host: string): Promise<string> {
    const now = clock();
    if (token && token.expiresAt > now.getTime() + 60_000) return token.value;
    let response: SingapayHttpResponse | null = null;
    for (const zone of ["Asia/Jakarta", "UTC"] as const) {
      response = await send(
        {
          method: "POST",
          url: `${host}/api/v1.1/access-token/b2b`,
          headers: { accept: "application/json", "content-type": "application/json", "x-partner-id": credentials.apiKey, "x-client-id": credentials.clientId, "x-signature": tokenSignature(credentials.clientId, credentials.clientSecret, dateStamp(now, zone)) },
          body: JSON.stringify({ grant_type: "client_credentials" }),
        },
        "token",
      );
      if (response.status !== 401 || dateStamp(now, "Asia/Jakarta") === dateStamp(now, "UTC")) break;
    }
    if (!response || response.status !== 200) throw failure(response ?? { status: 502, body: null }, "token");
    const data = dataOf(response);
    const value = str(data?.access_token);
    if (!value) throw new ProviderError("Singapay token answered without an access token", true);
    const seconds = Number(data?.expires_in);
    token = { value, expiresAt: now.getTime() + (Number.isFinite(seconds) && seconds > 0 ? seconds : 3600) * 1000 };
    return value;
  }

  async function call(cfg: ProviderConfig, method: "GET" | "POST", path: string, what: string, body?: unknown): Promise<SingapayHttpResponse> {
    const host = hostFor(cfg);
    const request = async () =>
      send({ method, url: `${host}${path}`, headers: { accept: "application/json", "content-type": "application/json", authorization: `Bearer ${await accessToken(host)}`, "x-partner-id": credentials.apiKey }, body: body === undefined ? undefined : JSON.stringify(body) }, what);
    const response = await request();
    // An expired or revoked token: get a new one and ask again. A POST refused for its token did nothing.
    if (response.status === 401 && token) {
      token = null;
      return request();
    }
    return response;
  }

  const account = (config: Record<string, unknown>) => {
    const id = str(config.accountId) ?? credentials.accountId;
    if (!id) throw new ProviderError("Singapay accountId is not set in the provider config or SINGAPAY_ACCOUNT_ID", false);
    return encodeURIComponent(id);
  };

  return {
    id: "singapay",
    capabilities: (cfg) => {
      return { methods: [{ method: "qris", minAmount: 1 }], cancel: "none", refund: { full: false, partial: false, unsupportedMethods: ["qris"] }, webhookAuth: "hmac", lateSettlement: true };
    },

    async createCharge(cfg, input) {
      if (input.method !== "qris") throw new ProviderError(`Singapay cannot do ${input.method} yet`, false);
      if (!Number.isSafeInteger(input.amount) || input.amount <= 0) throw new ProviderError("amount must be whole rupiah", false);
      const response = await call(cfg, "POST", `/api/v1.0/qris-dynamic/${account(cfg.config)}/generate-qr`, "QRIS charge", { amount: input.amount, expired_at: input.expireAt.toISOString(), merchant_reff_no: input.providerRef });
      if (response.status !== 200 && response.status !== 201) throw failure(response, "QRIS charge");
      const data = dataOf(response);
      if (str(data?.merchant_reff_no) !== input.providerRef) throw new ProviderError("Singapay QRIS charge answered for another payment", false);
      const qr = str(data?.qr_data);
      const id = data?.id;
      // A QR was probably made but its answer is unusable: not retryable, since a retry would make a second QR.
      if (!qr || (typeof id !== "number" && typeof id !== "string")) throw new ProviderError("Singapay QRIS charge answered without a QR or an id", false);
      return { instruction: { kind: "qr_string", value: qr, expires_at: input.expireAt.toISOString() }, providerFee: null, providerTxnId: String(id) };
    },

    async getCharge(cfg, providerRef, hint): Promise<ChargeSnapshot> {
      const txn = hint?.providerTxnId;
      if (!txn || !/^\d{1,18}$/.test(txn)) throw new ProviderError("Singapay status needs the transaction id returned when the QR was made", false);
      const response = await call(cfg, "GET", `/api/v1.0/qris-dynamic/${account(cfg.config)}/inquiry-status/${txn}`, "status");
      const empty = { providerRef, paidAmount: null, paidAt: null, providerFee: null };
      if (response.status === 404) return { ...empty, state: "not_found" };
      if (response.status !== 200) throw failure(response, "status");
      const data = dataOf(response);
      if (!data || String(data.id) !== txn) throw new ProviderError("Singapay status answered for another transaction", false);
      // Never take a status for another of our payments: the reference we sent comes back on the transaction.
      if (str(data.merchant_reff_no) !== providerRef) throw new ProviderError("Singapay status answered for another payment", false);
      const state = singapayState(str(data.status_computed) ?? str(data.status));
      const amount = typeof data.total_amount === "number" && Number.isSafeInteger(data.total_amount) ? data.total_amount : null;
      // The payment time is left null: the docs do not name a field we trust, so Pay uses the time it learned of it.
      return { ...empty, state, paidAmount: state === "paid" ? amount : null };
    },
  };
}
