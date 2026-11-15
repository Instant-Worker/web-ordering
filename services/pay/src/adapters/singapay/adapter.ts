import { CardDeclinedError, ProviderError, type ProviderRefusal, type CardInput, type ChargeInput, type ChargeResult, type ChargeSnapshot, type ChargeState, type ProviderAdapter, type ProviderConfig } from "../../adapter.ts";
import { dateStamp, tokenSignature } from "./signature.ts";
import type { SingapayHttpResponse, SingapayTransport } from "./transport.ts";

/*
 * Singapay QRIS, virtual account and e-wallet behind Pay's ProviderAdapter. Ported from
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
 * - virtual account (PAY-12): POST /api/v1.0/virtual-accounts/{account} makes a temporary, closed, single-use VA
 *   (`merchant_reff_no` = provider_ref, `expired_at` in epoch milliseconds). The payment is read from
 *   GET /api/v1.0/va-transactions/{account}?merchant_reff_no=, and the VA itself tells when it expired. NOT idempotent;
 * - e-wallet (PAY-12): POST /api/v2.0/ewallet-native/create-order answers `checkout_url` and `checkout_url_app`; the status
 *   is GET /api/v1.0/ewallet-native/{account}/inquiry-status/{id}. Singapay does OVO, ShopeePay and DANA, not GoPay;
 * - card (PAY-14, owner decision 14 Nov 2026): POST /api/v2.0/card/{account}/payment takes the card number, expiry and
 *   CVV from this server, so Pay handles raw card data (PCI DSS SAQ D, docs/security/card-payments.md). The card lives in
 *   memory for that one call: it is never stored, logged, hashed or put in an error message (the failure text of a card
 *   call is a fixed sentence). The answer is `action` redirect (3-D Secure: `payment_url`) or complete; the status is
 *   GET .../card/{account}/inquiry-status/{id}; PATCH .../card/{account}/cancel/{id} voids or refunds the whole payment.
 *   Assumptions to check in the sandbox: the inquiry and cancel paths, `merchant_reff_no` on the card payment, and that a
 *   `payment_url` is always given when `requires_3ds` is true.
 * Not done: cancel before payment, refund of QRIS, VA and e-wallet (a refund goes to the manual queue; Singapay has no API for them).
 */

export const SINGAPAY_HOSTS = { sandbox: "https://sandbox-payment-b2b.singapay.id", production: "https://payment-b2b.singapay.id" } as const;

/** Singapay's virtual account banks and each one's default ceiling in rupiah (docs, "Supported banks"; raised per merchant tier). Pay's method code is `va_<bank>` in lower case. */
export const SINGAPAY_VA_BANKS: Record<string, number> = {
  BCA: 10_000_000,
  BNI: 250_000_000,
  BRI: 250_000_000,
  MANDIRI: 100_000_000,
  PERMATA: 50_000_000,
  MAYBANK: 250_000_000,
  CIMB: 50_000_000,
  BSI: 250_000_000,
  MUAMALAT: 250_000_000,
  BNC: 250_000_000,
  OCBC: 250_000_000,
  DANAMON: 250_000_000,
};

/** Pay's method code to Singapay's `ewallet_vendor`. DANA's code is in the docs; OVO and ShopeePay follow the same pattern (assumption, check in the sandbox). Singapay has no GoPay. */
export const SINGAPAY_EWALLETS: Record<string, string> = { ewallet_ovo: "EWALLET_OVO", ewallet_shopeepay: "EWALLET_SHOPEEPAY", ewallet_dana: "EWALLET_DANA" };

const vaBankOf = (method: string): string | null => {
  const bank = method.startsWith("va_") ? method.slice(3).toUpperCase() : null;
  return bank && Object.hasOwn(SINGAPAY_VA_BANKS, bank) ? bank : null;
};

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

/**
 * Reads a 400 or 422 reason from Singapay's own words. Singapay's error texts are not documented: the patterns below are an
 * assumption to confirm against a real sandbox refusal. An answer that matches none stays a plain refusal.
 */
export function refusalOf(status: number, message: string | null): ProviderRefusal | undefined {
  if (!message || (status !== 400 && status !== 422)) return undefined;
  const about = /(amount|nominal|jumlah)/i.test(message);
  const low = about && /\b(min(imum|imal)?|too (low|small)|terlalu (kecil|rendah)|at least|kurang dari)\b/i.test(message);
  const high = about && /\b(max(imum|imal)?|too (high|large|big)|terlalu (besar|tinggi)|exceed|melebihi|lebih dari)\b/i.test(message);
  // A message that names both limits ("between X and Y") does not say which one this amount broke.
  if (low && !high) return "amount_too_low";
  if (high && !low) return "amount_too_high";
  if (!low && !high && /(phone|msisdn|handphone|nomor ?hp|no\.? ?hp)/i.test(message)) return "phone_invalid";
  return undefined;
}

function failure(response: SingapayHttpResponse, what: string): ProviderError {
  const error = ((response.body ?? {}) as Record<string, unknown>).error as Record<string, unknown> | undefined;
  const message = str(error?.message);
  const retryable = response.status >= 500 || response.status === 408 || response.status === 429;
  return new ProviderError(`Singapay ${what} answered ${response.status}${message ? `: ${message.slice(0, 200)}` : ""}`, retryable, false, refusalOf(response.status, message));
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

  const rupiahOf = (value: unknown): number | null => {
    if (typeof value === "object" && value !== null) {
      const o = value as Record<string, unknown>;
      return rupiahOf(o.value ?? o.amount ?? o.gross ?? null);
    }
    const n = typeof value === "string" && value.trim() ? Number(value) : value;
    return typeof n === "number" && Number.isSafeInteger(n) ? n : null;
  };

  const empty = (providerRef: string): ChargeSnapshot => ({ providerRef, state: "pending", paidAmount: null, paidAt: null, providerFee: null });

  async function createQris(cfg: ProviderConfig, input: ChargeInput): Promise<ChargeResult> {
    const response = await call(cfg, "POST", `/api/v1.0/qris-dynamic/${account(cfg.config)}/generate-qr`, "QRIS charge", { amount: input.amount, expired_at: input.expireAt.toISOString(), merchant_reff_no: input.providerRef });
    if (response.status !== 200 && response.status !== 201) throw failure(response, "QRIS charge");
    const data = dataOf(response);
    if (str(data?.merchant_reff_no) !== input.providerRef) throw new ProviderError("Singapay QRIS charge answered for another payment", false);
    const qr = str(data?.qr_data);
    const id = data?.id;
    // A QR was probably made but its answer is unusable: not retryable, since a retry would make a second QR.
    if (!qr || (typeof id !== "number" && typeof id !== "string")) throw new ProviderError("Singapay QRIS charge answered without a QR or an id", false);
    return { instruction: { kind: "qr_string", value: qr, expires_at: input.expireAt.toISOString() }, providerFee: null, providerTxnId: String(id) };
  }

  async function createVa(cfg: ProviderConfig, input: ChargeInput, bank: string): Promise<ChargeResult> {
    const response = await call(cfg, "POST", `/api/v1.0/virtual-accounts/${account(cfg.config)}`, "virtual account", {
      bank_code: bank,
      kind: "temporary",
      amount_type: "closed",
      amount: input.amount,
      max_usage: 1,
      merchant_reff_no: input.providerRef,
      expired_at: String(input.expireAt.getTime()),
      // BCA refuses a virtual account without a name (422); the other banks show it too. A guest who gave none shows as "Pelanggan".
      name: (str(input.metadata.customer_name) ?? "Pelanggan").slice(0, 200),
    });
    if (response.status !== 200 && response.status !== 201) throw failure(response, "virtual account");
    const data = dataOf(response);
    if (str(data?.merchant_reff_no) !== input.providerRef) throw new ProviderError("Singapay virtual account answered for another payment", false);
    const number = str(data?.number);
    const rawId = data?.id;
    const id = typeof rawId === "number" ? String(rawId) : str(rawId);
    // A VA was probably made but its answer is unusable: not retryable, since a retry would make a second VA.
    if (!number || !/^\d{6,24}$/.test(number) || !id) throw new ProviderError("Singapay virtual account answered without a number or an id", false);
    return { instruction: { kind: "va_number", bank: bank.toLowerCase(), number, expires_at: input.expireAt.toISOString() }, providerFee: null, providerTxnId: id };
  }

  async function createEwallet(cfg: ProviderConfig, input: ChargeInput, vendor: string): Promise<ChargeResult> {
    const phone = str(input.metadata.customer_phone);
    if (vendor === "EWALLET_OVO" && !phone) throw new ProviderError("OVO needs the payer's phone number", false, false, "phone_invalid");
    const response = await call(cfg, "POST", "/api/v2.0/ewallet-native/create-order", "e-wallet charge", {
      account_id: account(cfg.config),
      amount: input.amount,
      ewallet_vendor: vendor,
      expired_at: input.expireAt.toISOString(),
      merchant_reff_no: input.providerRef,
      ...(phone ? { customer_phone: phone } : {}),
    });
    if (response.status !== 200 && response.status !== 201) throw failure(response, "e-wallet charge");
    const data = dataOf(response);
    if (str(data?.merchant_reff_no) !== input.providerRef) throw new ProviderError("Singapay e-wallet charge answered for another payment", false);
    const url = str(data?.checkout_url);
    const appUrl = str(data?.checkout_url_app);
    const id = data?.id;
    const hasId = typeof id === "number" || typeof id === "string";
    // OVO sends the payment request to the payer's app and gives no link (status awaiting_push): nothing to open.
    if (vendor === "EWALLET_OVO" && !url && !appUrl && hasId) {
      return { instruction: { kind: "app_push", wallet: "ovo", expires_at: input.expireAt.toISOString() }, providerFee: null, providerTxnId: String(id) };
    }
    if (!(url || appUrl) || (typeof id !== "number" && typeof id !== "string")) throw new ProviderError("Singapay e-wallet charge answered without a link or an id", false);
    return { instruction: { kind: "redirect_url", url: url ?? appUrl!, ...(appUrl && url ? { app_url: appUrl } : {}), expires_at: input.expireAt.toISOString() }, providerFee: null, providerTxnId: String(id) };
  }

  /** The card call's own failure: a fixed sentence plus the status, never Singapay's message, which could repeat card data. */
  const cardFailure = (response: SingapayHttpResponse, what: string, unknown = false) =>
    new ProviderError(`Singapay card ${what} answered ${response.status}`, !unknown && (response.status >= 500 || response.status === 408 || response.status === 429), unknown);

  async function createCard(cfg: ProviderConfig, input: ChargeInput, card: CardInput): Promise<ChargeResult> {
    let response: SingapayHttpResponse;
    try {
      response = await cardCall(cfg, input, card);
    } catch (error) {
      // No answer at all (timeout, dropped connection): the card may have been charged, so this is not a clean refusal.
      if (error instanceof ProviderError && error.retryable) throw new ProviderError("Singapay card payment did not answer; the charge may have gone through", false, true);
      throw error;
    }
    return readCard(response, input);
  }

  const cardCall = (cfg: ProviderConfig, input: ChargeInput, card: CardInput) =>
    call(cfg, "POST", `/api/v2.0/card/${account(cfg.config)}/payment`, "card payment", {
      amount: input.amount,
      merchant_reff_no: input.providerRef,
      card_number: card.number,
      card_expiry: card.expiry,
      card_cvv: card.cvv,
      card_holder_name: card.holderName,
      card_holder_email: card.holderEmail,
      customer_name: card.billing.name,
      customer_email: card.billing.email,
      customer_phone: card.billing.phone,
      customer_address: card.billing.address,
      customer_city: card.billing.city,
      customer_state: card.billing.state,
      customer_postal_code: card.billing.postalCode,
      customer_country: card.billing.country,
    });

  function readCard(response: SingapayHttpResponse, input: ChargeInput): ChargeResult {
    // A server error or a timeout may have come after the charge: unknown, never retried. A 4xx refused it.
    if (response.status !== 200 && response.status !== 201) {
      // A 4xx (not a rate limit) means Singapay looked at the card and refused it.
      if (response.status >= 400 && response.status < 500 && response.status !== 408 && response.status !== 429) throw new CardDeclinedError(`Singapay card payment answered ${response.status}`);
      throw cardFailure(response, "payment", response.status >= 500 || response.status === 408);
    }
    const data = dataOf(response);
    const rawId = data?.id;
    const id = typeof rawId === "number" ? String(rawId) : str(rawId);
    // The card may have been charged but the answer is unusable: not retryable, a retry would charge it twice.
    if (!id) throw new ProviderError("Singapay card payment answered without an id", false, true);
    if (data?.status === "failed") throw new CardDeclinedError("Singapay card payment was declined");
    const url = str(data?.payment_url);
    if (data?.action === "redirect" || data?.requires_3ds === true) {
      if (!url) throw new ProviderError("Singapay card payment needs 3-D Secure but gave no page", false);
      return { instruction: { kind: "redirect_url", url, expires_at: input.expireAt.toISOString() }, providerFee: null, providerTxnId: id };
    }
    return { instruction: { kind: "card_processing" }, providerFee: null, providerTxnId: id };
  }

  async function cardStatus(cfg: ProviderConfig, providerRef: string, txn: string | null | undefined): Promise<ChargeSnapshot> {
    // A charge whose answer never arrived has no id to look up: it stays pending and the operator reconciles it (docs/security/card-payments.md).
    if (!txn) return empty(providerRef);
    if (!/^\d{1,18}$/.test(txn)) throw new ProviderError("Singapay status needs the transaction id returned when the card was charged", false);
    const response = await call(cfg, "GET", `/api/v2.0/card/${account(cfg.config)}/inquiry-status/${txn}`, "card status");
    if (response.status === 404) return { ...empty(providerRef), state: "not_found" };
    if (response.status !== 200) throw cardFailure(response, "status");
    const data = dataOf(response);
    if (!data || String(data.id) !== txn) throw new ProviderError("Singapay card status answered for another transaction", false);
    // The reference comes back on the transaction when Singapay sends it; an answer without one is taken by its id alone, which matched above.
    if (str(data.merchant_reff_no) && str(data.merchant_reff_no) !== providerRef) throw new ProviderError("Singapay card status answered for another payment", false);
    const status = str(data.status_computed) ?? str(data.status);
    // Refunded and cancelled card payments are no longer a payment that stands.
    const state = status === "cancelled" || status === "refunded" ? "cancelled" : singapayState(status);
    return { ...empty(providerRef), state, paidAmount: state === "paid" ? rupiahOf(data.total_amount ?? data.amount) : null };
  }

  async function qrisStatus(cfg: ProviderConfig, providerRef: string, txn: string | null | undefined): Promise<ChargeSnapshot> {
    if (!txn || !/^\d{1,18}$/.test(txn)) throw new ProviderError("Singapay status needs the transaction id returned when the QR was made", false);
    const response = await call(cfg, "GET", `/api/v1.0/qris-dynamic/${account(cfg.config)}/inquiry-status/${txn}`, "status");
    return readStatus(response, providerRef, txn);
  }

  async function ewalletStatus(cfg: ProviderConfig, providerRef: string, txn: string | null | undefined): Promise<ChargeSnapshot> {
    if (!txn || !/^\d{1,18}$/.test(txn)) throw new ProviderError("Singapay status needs the transaction id returned when the checkout was made", false);
    const response = await call(cfg, "GET", `/api/v1.0/ewallet-native/${account(cfg.config)}/inquiry-status/${txn}`, "status");
    return readStatus(response, providerRef, txn);
  }

  /** The status answer of QRIS and e-wallet: a transaction with `status_computed` and `total_amount`. */
  function readStatus(response: SingapayHttpResponse, providerRef: string, txn: string): ChargeSnapshot {
    if (response.status === 404) return { ...empty(providerRef), state: "not_found" };
    if (response.status !== 200) throw failure(response, "status");
    const data = dataOf(response);
    if (!data || String(data.id) !== txn) throw new ProviderError("Singapay status answered for another transaction", false);
    // Never take a status for another of our payments: the reference we sent comes back on the transaction.
    if (str(data.merchant_reff_no) !== providerRef) throw new ProviderError("Singapay status answered for another payment", false);
    const state = singapayState(str(data.status_computed) ?? str(data.status));
    // The payment time is left null: the docs do not name a field we trust, so Pay uses the time it learned of it.
    return { ...empty(providerRef), state, paidAmount: state === "paid" ? rupiahOf(data.total_amount) : null };
  }

  async function vaStatus(cfg: ProviderConfig, providerRef: string, txn: string | null | undefined): Promise<ChargeSnapshot> {
    if (!txn || !/^[A-Za-z0-9_-]{1,64}$/.test(txn)) throw new ProviderError("Singapay status needs the virtual account id returned when it was made", false);
    const acct = account(cfg.config);
    const list = await call(cfg, "GET", `/api/v1.0/va-transactions/${acct}?merchant_reff_no=${encodeURIComponent(providerRef)}&per_page=50`, "virtual account payments");
    if (list.status !== 200) throw failure(list, "virtual account payments");
    const rows = Array.isArray((list.body as { data?: unknown } | null)?.data) ? ((list.body as { data: unknown[] }).data as Record<string, unknown>[]) : [];
    // Only a payment made into this payment's own virtual account counts.
    const mine = rows.filter((row) => str(row.merchant_reff_no) === providerRef);
    // The list may use the status API's word ("success") or the webhook's ("paid"); singapayState reads both.
    const paid = mine.find((row) => singapayState(str(row.status)) === "paid");
    if (paid) {
      // The docs say epoch milliseconds; a value under 1e12 can only be seconds, and read as milliseconds it would be 1970,
      // which the late-payment check would take as "paid in time".
      const at = Number(paid.processed_timestamp);
      const ms = Number.isFinite(at) && at > 0 ? (at < 1e12 ? at * 1000 : at) : null;
      return { ...empty(providerRef), state: "paid", paidAmount: rupiahOf(paid.amount), paidAt: ms === null ? null : new Date(ms) };
    }
    const response = await call(cfg, "GET", `/api/v1.0/virtual-accounts/${acct}/${encodeURIComponent(txn)}`, "virtual account");
    if (response.status === 404) return { ...empty(providerRef), state: "not_found" };
    if (response.status !== 200) throw failure(response, "virtual account");
    const data = dataOf(response);
    if (!data || str(data.id) !== txn) throw new ProviderError("Singapay virtual account answered for another account", false);
    if (str(data.merchant_reff_no) !== providerRef) throw new ProviderError("Singapay virtual account answered for another payment", false);
    const expiresAt = typeof data.expired_at === "number" ? data.expired_at : null;
    const expired = ["expired", "inactive", "deleted"].includes(String(data.status).toLowerCase()) || (expiresAt !== null && expiresAt < clock().getTime());
    // A failed or reversed bank transfer leaves a single-use VA payable until it expires, so it stays pending.
    return { ...empty(providerRef), state: expired ? "expired" : "pending" };
  }

  return {
    id: "singapay",
    capabilities: () => ({
      methods: [
        // Singapay refused QRIS Rp100 and took Rp1.000 in the dev sandbox (QA 15 Nov 2026, #1520); its documented minimum is not known,
        // so Rp1.000 is the smallest amount seen to work. Lower it once the real limit is confirmed from Singapay.
        { method: "qris", minAmount: 1_000 },
        ...Object.entries(SINGAPAY_VA_BANKS).map(([bank, max]) => ({ method: `va_${bank.toLowerCase()}`, minAmount: 10_000, maxAmount: max })),
        ...Object.keys(SINGAPAY_EWALLETS).map((method) => ({ method, minAmount: 1_000, maxAmount: 20_000_000 })),
        { method: "card", minAmount: 10_000 },
      ],
      cancel: "none",
      refund: { full: true, partial: false, unsupportedMethods: ["qris", ...Object.keys(SINGAPAY_VA_BANKS).map((b) => `va_${b.toLowerCase()}`), ...Object.keys(SINGAPAY_EWALLETS)] },
      webhookAuth: "hmac",
      lateSettlement: true,
    }),

    async createCharge(cfg, input) {
      if (!Number.isSafeInteger(input.amount) || input.amount <= 0) throw new ProviderError("amount must be whole rupiah", false);
      if (input.method === "qris") return createQris(cfg, input);
      if (input.method === "card") {
        if (!input.card) throw new ProviderError("A card payment needs the card", false);
        return createCard(cfg, input, input.card);
      }
      const bank = vaBankOf(input.method);
      if (bank) return createVa(cfg, input, bank);
      const vendor = SINGAPAY_EWALLETS[input.method];
      if (vendor) return createEwallet(cfg, input, vendor);
      throw new ProviderError(`Singapay cannot do ${input.method} yet`, false);
    },

    async getCharge(cfg, providerRef, hint): Promise<ChargeSnapshot> {
      const txn = hint?.providerTxnId;
      if (hint?.method === "qris") return qrisStatus(cfg, providerRef, txn);
      if (hint?.method === "card") return cardStatus(cfg, providerRef, txn);
      if (hint?.method && vaBankOf(hint.method)) return vaStatus(cfg, providerRef, txn);
      if (hint?.method && SINGAPAY_EWALLETS[hint.method]) return ewalletStatus(cfg, providerRef, txn);
      return qrisStatus(cfg, providerRef, txn);
    },

    /** Only a card payment is refunded by Singapay (the rest are `unsupportedMethods`, so Pay never asks). It voids or refunds the whole payment. */
    async refund(cfg, input) {
      const txn = input.providerTxnId;
      if (!txn || !/^\d{1,18}$/.test(txn)) throw new ProviderError("A card refund needs the transaction id of the charge", false);
      const host = hostFor(cfg);
      const request = async () => send({ method: "PATCH", url: `${host}/api/v2.0/card/${account(cfg.config)}/cancel/${txn}`, headers: { accept: "application/json", "content-type": "application/json", authorization: `Bearer ${await accessToken(host)}`, "x-partner-id": credentials.apiKey } }, "card cancel");
      const response = await request();
      if (response.status !== 200) {
        if (response.status >= 500 || response.status === 429) throw cardFailure(response, "cancel");
        return { outcome: "refused", providerRefundRef: null, message: `Singapay refused the card refund (${response.status})` };
      }
      return { outcome: "succeeded", providerRefundRef: txn, message: null };
    },
  };
}
