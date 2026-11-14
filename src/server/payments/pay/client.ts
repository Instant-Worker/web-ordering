import {
  PaymentProviderError,
  assertRupiah,
  type CheckoutSession,
  type GuestCard,
  type PaymentProvider,
  type PaymentRequest,
  type ProviderPaymentState,
  type ProviderPaymentStatus,
  type QrisCharge,
  type QrisChargeRequest,
  type RefundRequest,
  type RefundResult,
} from "@/lib/integrations/payment-provider";
import { orderCodeOfPayMethod, payMethodOf } from "@/lib/payments/pay-methods";
import { payConfigFromEnv, type PayConfig } from "./config";

/*
 * Servana Pay behind the provider-neutral PaymentProvider (docs/prd/payment-service.md, PAY-08). The only
 * module that knows Pay's request and response shapes (services/pay/openapi.yaml). Our payment id is
 * the Pay `reference`, so a payment is found again from it and no Pay id is stored here. Money is
 * integer rupiah on both sides. Pay answers a paid state only after it checked the gateway itself.
 */

export interface PayHttpRequest {
  method: "GET" | "POST" | "PUT" | "DELETE";
  url: string;
  headers: Record<string, string>;
  body?: string;
}
export interface PayHttpResponse {
  status: number;
  /** Parsed JSON, or null when empty or not JSON. */
  body: unknown;
}
export type PayTransport = (
  request: PayHttpRequest,
) => Promise<PayHttpResponse>;

export function fetchPayTransport(timeoutMs = 15_000): PayTransport {
  return async (request) => {
    const response = await fetch(request.url, {
      method: request.method,
      headers: request.headers,
      body: request.body,
      signal: AbortSignal.timeout(timeoutMs),
      cache: "no-store",
    });
    const text = await response.text();
    let body: unknown = null;
    try {
      body = text ? JSON.parse(text) : null;
    } catch {
      body = null;
    }
    return { status: response.status, body };
  };
}

/** Pay payment statuses mapped to the contract. Only `paid` moves money in; refunded states are left for an operator. */
export function payState(
  status: string | null,
  substatus: string | null,
): ProviderPaymentState {
  switch (status) {
    case "paid":
      return substatus === "review" ? "review" : "paid";
    case "created":
    case "pending":
      return "pending";
    case "failed":
      return "failed";
    case "expired":
      return "expired";
    case "cancelled":
      return "cancelled";
    default:
      return "other";
  }
}

const text = (value: unknown): string | null =>
  typeof value === "string" && value.trim() ? value.trim() : null;
const obj = (value: unknown): Record<string, unknown> =>
  value && typeof value === "object" ? (value as Record<string, unknown>) : {};
const rupiah = (value: unknown): number | null => {
  const n = typeof value === "string" ? Number(value) : value;
  return typeof n === "number" && Number.isSafeInteger(n) ? n : null;
};

function failure(
  response: PayHttpResponse,
  what: string,
): PaymentProviderError {
  const error = obj(obj(response.body).error);
  const code = text(error.code);
  return new PaymentProviderError(
    `Servana Pay ${what} failed (${response.status}${code ? ` ${code}` : ""})`,
    response.status >= 500 || response.status === 429,
    { status: response.status, code, message: text(error.message), details: obj(error.details) },
  );
}

/** What Studio's Servana Pay screens read and set (PAY-07). Shapes of services/pay/openapi.yaml, merchant setup. */
export interface PayMethodSetting {
  method: string;
  store_id: string | null;
  enabled: boolean;
  min_amount: number | null;
  max_amount: number | null;
}
export interface PayGateway {
  provider: string;
  environment: "sandbox";
  /** null until the gateway is connected for this merchant. */
  status: "draft" | "sandbox_ok" | "active" | "degraded" | "disabled" | null;
  verified_at: string | null;
  /** Pay's reading of the gateway: degraded after repeated refused charges, and clears by itself. */
  health?: "ok" | "degraded";
  degraded_since?: string | null;
  /** The merchant's own gateway account (Singapay account id); null = the deployment's. */
  account_id?: string | null;
  supported_methods: {
    method: string;
    min_amount: number | null;
    max_amount: number | null;
  }[];
  methods: PayMethodSetting[];
}
export interface PaySetup {
  stores: { store_id: string; name: string }[];
  gateways: PayGateway[];
}
/** One payment as the history lists it (openapi.yaml, Payment). `reference` is Order's own payment id. */
export interface PayPaymentRow {
  payment_id: string;
  store_id: string | null;
  reference: string;
  amount: number;
  /** What the gateway took, once paid. */
  paid_amount: number | null;
  method: string;
  status: string;
  created_at: string;
  paid_at: string | null;
  cancel_reason_text: string | null;
  refunds: { refund_id: string; amount: number; status: string; mode: string; reason: string }[];
}
export interface PayRefundRow {
  refund_id: string;
  payment_id: string;
  amount: number;
  status: string;
  mode: string;
  reason: string;
  created_at: string;
  payment: { reference: string; method: string; store_id: string | null; amount: number; paid_amount: number };
  completed: { at: string; by: string | null; note: string | null } | null;
}
export interface PayPage<T> {
  data: T[];
  next_cursor: string | null;
}
export interface PayTest {
  test_id: string;
  provider: string;
  method: string;
  amount: number;
  instruction: { kind: string; value?: string };
  expires_at: string;
}
export type PayTestState =
  | "pending"
  | "paid"
  | "wrong_amount"
  | "expired"
  | "failed"
  | "cancelled"
  | "not_found";

/** Pay's body for a card, from the guest's form. */
const payCard = (c: GuestCard) => ({
  number: c.number,
  expiry: c.expiry,
  cvv: c.cvv,
  holder_name: c.holderName,
  holder_email: c.email,
  billing: { name: c.holderName, email: c.email, phone: c.phone, address: c.address, city: c.city, state: c.state, postal_code: c.postalCode, country: c.country },
});

function page<T>(body: unknown): PayPage<T> {
  const data = obj(body);
  if (!Array.isArray(data.data)) throw unknownShape();
  return { data: data.data as T[], next_cursor: text(data.next_cursor) };
}

const unknownShape = () =>
  new PaymentProviderError(
    "Servana Pay answered in a shape Studio does not know",
    false,
    { status: 502, code: "bad_response" },
  );

/** The Pay client of one merchant, for the Studio screens; null when this server is not set up to reach Pay. */
export function payClientFor(merchantId: string, timeoutMs?: number): PayPaymentProvider | null {
  const config = payConfigFromEnv();
  return config
    ? new PayPaymentProvider(config, merchantId, fetchPayTransport(timeoutMs))
    : null;
}

/** The contract status of one Pay payment row, or `not_found` when Pay has none for the reference. */
function statusOf(providerPaymentId: string, payment: Record<string, unknown> | null): ProviderPaymentStatus {
  if (!payment) {
    return {
      providerPaymentId,
      state: "not_found",
      transactionId: null,
      grossAmountRupiah: null,
      methodCode: null,
      paymentType: null,
      rawStatus: null,
      fraudStatus: null,
    };
  }
  const status = text(payment.status);
  return {
    providerPaymentId,
    state: payState(status, text(payment.substatus)),
    transactionId: text(payment.payment_id),
    grossAmountRupiah: rupiah(payment.amount),
    // Pay's `ewallet_dana` is Order's `dana`; a code Order does not know is kept as it came.
    methodCode: text(payment.method) ? (orderCodeOfPayMethod(text(payment.method)!) ?? text(payment.method)) : null,
    paymentType: text(payment.method),
    rawStatus: status,
    fraudStatus: null,
  };
}

export class PayPaymentProvider implements PaymentProvider {
  readonly provider = "servana_pay";
  private token: { value: string; expiresAt: number } | null = null;

  constructor(
    private readonly config: Pick<
      PayConfig,
      "baseUrl" | "clientId" | "clientSecret"
    >,
    private readonly merchantId: string,
    private readonly transport: PayTransport,
    private readonly now: () => number = Date.now,
  ) {}

  private async call(
    method: "GET" | "POST" | "PUT" | "DELETE",
    path: string,
    body?: unknown,
    idempotencyKey?: string,
  ): Promise<PayHttpResponse> {
    const send = async (token: string) => {
      try {
        return await this.transport({
          method,
          url: `${this.config.baseUrl}${path}`,
          headers: {
            authorization: `Bearer ${token}`,
            accept: "application/json",
            ...(body !== undefined
              ? { "content-type": "application/json" }
              : {}),
            ...(idempotencyKey ? { "idempotency-key": idempotencyKey } : {}),
          },
          body: body === undefined ? undefined : JSON.stringify(body),
        });
      } catch {
        throw new PaymentProviderError("Servana Pay did not answer", true);
      }
    };
    const response = await send(await this.accessToken());
    if (response.status !== 401) return response;
    // The token may have been revoked early: one fresh token, one retry (Pay calls here are idempotent).
    this.token = null;
    return send(await this.accessToken());
  }

  private async accessToken(): Promise<string> {
    if (this.token && this.token.expiresAt > this.now() + 30_000)
      return this.token.value;
    let response: PayHttpResponse;
    try {
      response = await this.transport({
        method: "POST",
        url: `${this.config.baseUrl}/auth/token`,
        headers: {
          "content-type": "application/json",
          accept: "application/json",
        },
        body: JSON.stringify({
          client_id: this.config.clientId,
          client_secret: this.config.clientSecret,
        }),
      });
    } catch {
      throw new PaymentProviderError("Servana Pay did not answer", true);
    }
    const data = obj(response.body);
    const value = text(data.access_token);
    if (response.status !== 200 || !value) throw failure(response, "sign-in");
    this.token = {
      value,
      expiresAt:
        this.now() +
        (typeof data.expires_in === "number" ? data.expires_in : 600) * 1000,
    };
    return value;
  }

  private async open(input: {
    providerPaymentId: string;
    amountRupiah: number;
    method: string;
    expiryMinutes: number;
    description?: string;
    /** The payer's phone, for the wallets that ask for it (OVO). Kept in Pay's payment metadata, never logged here. */
    phone?: string | null;
    /** The payer's name: BCA needs one for its virtual account. */
    name?: string | null;
    /** A card payment's card: goes in the request body only, never into the metadata, a log or an error. */
    card?: GuestCard;
  }) {
    assertRupiah(input.amountRupiah);
    const payMethod = payMethodOf(input.method);
    if (!payMethod) throw new PaymentProviderError(`Servana Pay cannot take ${input.method}`, false);
    const response = await this.call(
      "POST",
      "/payments",
      {
        merchant_id: this.merchantId,
        reference: input.providerPaymentId,
        amount: input.amountRupiah,
        method: payMethod,
        expires_in: Math.min(
          86_400,
          Math.max(60, Math.round(input.expiryMinutes * 60)),
        ),
        ...(input.description ? { description: input.description } : {}),
        ...(input.card ? { card: payCard(input.card) } : {}),
        ...(input.phone || input.name ? { metadata: { ...(input.phone ? { customer_phone: input.phone } : {}), ...(input.name ? { customer_name: input.name.slice(0, 200) } : {}) } } : {}),
      },
      // One Pay payment per our payment id: a retry returns the first answer.
      `order-payment:${input.providerPaymentId}`,
    );
    if (response.status !== 200 && response.status !== 201)
      throw failure(response, "payment");
    const data = obj(response.body);
    return { id: text(data.payment_id), instruction: obj(data.instruction) };
  }

  async createCheckout(input: PaymentRequest): Promise<CheckoutSession> {
    const method = input.methods[0];
    if (!method) throw new PaymentProviderError("no payment method", false);
    const { instruction } = await this.open({
      providerPaymentId: input.providerPaymentId,
      amountRupiah: input.amountRupiah,
      method,
      expiryMinutes: input.expiryMinutes,
      phone: input.customer?.phone ?? null,
      name: input.customer?.firstName ?? null,
      ...(input.card ? { card: input.card } : {}),
    });
    // The guest page opens a gateway page from a token or link. What it needs goes in `token`: a QR string
    // (QRIS, PAY-08b), the account number of a virtual account, or the wallet's link (PAY-13). Which of the
    // three it is follows from the method of the payment.
    // An app push (OVO) has nothing to show but the wallet's name; the guest page tells them to approve it in the app.
    const token = text(instruction.token) ?? text(instruction.value) ?? text(instruction.number) ?? text(instruction.url) ?? (instruction.kind === "app_push" ? text(instruction.wallet) : instruction.kind === "card_processing" ? "card_processing" : null);
    if (!token)
      throw new PaymentProviderError(
        "Servana Pay gave no payment instruction",
        false,
      );
    return {
      providerPaymentId: input.providerPaymentId,
      token,
      redirectUrl: text(instruction.url) ?? "",
    };
  }

  async createQrisCharge(input: QrisChargeRequest): Promise<QrisCharge> {
    const { id, instruction } = await this.open({
      providerPaymentId: input.providerPaymentId,
      amountRupiah: input.amountRupiah,
      method: "qris",
      expiryMinutes: input.expiryMinutes,
    });
    const qrString =
      instruction.kind === "qr_string" ? text(instruction.value) : null;
    if (!qrString)
      throw new PaymentProviderError("Servana Pay gave no QRIS code", false);
    return {
      providerPaymentId: input.providerPaymentId,
      qrString,
      providerTransactionId: id,
    };
  }

  private async find(
    providerPaymentId: string,
  ): Promise<Record<string, unknown> | null> {
    const query = new URLSearchParams({
      merchant_id: this.merchantId,
      reference: providerPaymentId,
    });
    const response = await this.call("GET", `/payments?${query}`);
    if (response.status !== 200) throw failure(response, "status check");
    const rows = obj(response.body).data;
    const payment = Array.isArray(rows)
      ? rows.map(obj).find((row) => row.reference === providerPaymentId)
      : undefined;
    return payment ?? null;
  }

  async getStatus(providerPaymentId: string): Promise<ProviderPaymentStatus> {
    return statusOf(providerPaymentId, await this.find(providerPaymentId));
  }

  /**
   * Asks Servana Pay to ask the gateway right now (`?refresh=true`; Pay allows it once every few seconds per payment),
   * for the guest's "Saya sudah bayar". Pay's own poller asks every 10 seconds to a minute; this is the same question on demand.
   */
  async refreshStatus(providerPaymentId: string): Promise<ProviderPaymentStatus> {
    const found = await this.find(providerPaymentId);
    const id = text(found?.payment_id);
    if (!id) return statusOf(providerPaymentId, found);
    const response = await this.call("GET", `/payments/${encodeURIComponent(id)}?refresh=true`);
    if (response.status !== 200) throw failure(response, "status refresh");
    return statusOf(providerPaymentId, obj(response.body));
  }

  async cancel(providerPaymentId: string): Promise<ProviderPaymentStatus> {
    const payment = await this.find(providerPaymentId);
    const id = text(payment?.payment_id);
    if (id) {
      const response = await this.call(
        "POST",
        `/payments/${id}/cancel`,
        undefined,
        `order-cancel:${providerPaymentId}`,
      );
      // Not cancellable (already paid): the status below says so.
      if (response.status >= 500 || response.status === 429)
        throw failure(response, "cancel");
    }
    return this.getStatus(providerPaymentId);
  }

  async refund(input: RefundRequest): Promise<RefundResult> {
    assertRupiah(input.amountRupiah, "Refund amount");
    const payment = await this.find(input.providerPaymentId);
    const id = text(payment?.payment_id);
    if (!id)
      return {
        outcome: "refused",
        providerRef: null,
        message: "Servana Pay has no such payment",
        raw: null,
      };
    const response = await this.call(
      "POST",
      `/payments/${id}/refunds`,
      { amount: input.amountRupiah, reason: input.reason.slice(0, 200) },
      `order-refund:${input.idempotencyKey}`,
    );
    if (response.status >= 500 || response.status === 429)
      throw failure(response, "refund");
    const data = obj(response.body);
    if (response.status !== 200 && response.status !== 201) {
      return {
        outcome: "refused",
        providerRef: null,
        message: text(obj(data.error).message),
        raw: { status: response.status, error: data.error ?? null },
      };
    }
    // Only `succeeded` is money back. `pending` (the gateway still working) and `pending_manual` (staff
    // return it at the gateway) stay with staff until it is.
    const done = data.status === "succeeded";
    return {
      outcome: done ? "refunded" : "refused",
      providerRef: text(data.refund_id),
      message: done ? null : "Refund menunggu pengembalian manual di gateway",
      raw: {
        refund_id: data.refund_id ?? null,
        status: data.status ?? null,
        mode: data.mode ?? null,
      },
    };
  }

  /**
   * Records money the cashier took at the counter (cash, EDC): a `cashier` payment for exactly this amount,
   * then its confirmation. Every call carries a key made from our payment id, so repeating the whole thing,
   * or half of it, after a failure changes nothing. Returns Pay's payment status.
   */
  async recordCashierPayment(input: {
    paymentId: string;
    storeId: string;
    amountRupiah: number;
    confirmedBy: string | null;
  }): Promise<string> {
    assertRupiah(input.amountRupiah);
    const create = await this.call(
      "POST",
      "/payments",
      {
        merchant_id: this.merchantId,
        store_id: input.storeId,
        reference: input.paymentId,
        purpose: "counter",
        amount: input.amountRupiah,
        method: "cashier",
        expires_in: 86_400,
      },
      `counter-cash:${input.paymentId}`,
    );
    if (create.status !== 200 && create.status !== 201)
      throw failure(create, "cashier payment");
    const id = text(obj(create.body).payment_id);
    if (!id) throw unknownShape();
    const confirm = await this.call(
      "POST",
      `/payments/${id}/confirm-cashier`,
      {
        amount: input.amountRupiah,
        ...(input.confirmedBy
          ? { confirmed_by: input.confirmedBy.slice(0, 120) }
          : {}),
      },
      `counter-cash-confirm:${input.paymentId}`,
    );
    if (confirm.status !== 200) throw failure(confirm, "cashier confirmation");
    return text(obj(confirm.body).status) ?? "unknown";
  }

  /**
   * Tells Pay that part of a recorded cashier payment went back to the guest. `refundedTotal` is the running
   * total after this refund, so the key is the same for a retry and new for the next refund. Pay keeps a
   * cashier refund as `pending_manual`: it is recorded, staff return the money.
   */
  async refundCashierPayment(input: {
    paymentId: string;
    amountRupiah: number;
    refundedTotal: number;
  }): Promise<void> {
    assertRupiah(input.amountRupiah, "Refund amount");
    const payment = await this.find(input.paymentId);
    const id = text(payment?.payment_id);
    if (!id)
      throw new PaymentProviderError("Servana Pay has no such payment", false);
    const response = await this.call(
      "POST",
      `/payments/${id}/refunds`,
      { amount: input.amountRupiah, reason: "Dikembalikan di kasir Counter" },
      `counter-cash-refund:${input.paymentId}:${input.refundedTotal}`,
    );
    if (response.status !== 200 && response.status !== 201)
      throw failure(response, "cashier refund");
  }

  private get base() {
    return `/merchants/${encodeURIComponent(this.merchantId)}`;
  }

  async getSetup(): Promise<PaySetup> {
    const response = await this.call("GET", `${this.base}/setup`);
    if (response.status !== 200) throw failure(response, "setup");
    const data = obj(response.body);
    if (!Array.isArray(data.stores) || !Array.isArray(data.gateways))
      throw unknownShape();
    return data as unknown as PaySetup;
  }

  async putStore(storeId: string, name: string): Promise<void> {
    const response = await this.call(
      "PUT",
      `${this.base}/stores/${encodeURIComponent(storeId)}`,
      { name },
    );
    if (response.status !== 200) throw failure(response, "store registration");
  }

  async connectGateway(provider: string): Promise<void> {
    const response = await this.call(
      "PUT",
      `${this.base}/gateways/${encodeURIComponent(provider)}`,
    );
    if (response.status !== 200) throw failure(response, "gateway connection");
  }

  /** Sets the merchant's gateway account, or clears it (null). Pay puts a tested gateway back to draft when it changes. */
  async putAccount(provider: string, accountId: string | null): Promise<void> {
    const response = await this.call(
      "PUT",
      `${this.base}/gateways/${encodeURIComponent(provider)}/account`,
      { account_id: accountId },
    );
    if (response.status !== 200) throw failure(response, "gateway account");
  }

  async putMethod(
    provider: string,
    method: string,
    input: {
      enabled: boolean;
      minAmount: number | null;
      maxAmount: number | null;
      /** One store; omitted = every store of the merchant. */
      storeId?: string;
    },
  ): Promise<void> {
    const response = await this.call(
      "PUT",
      `${this.base}/gateways/${encodeURIComponent(provider)}/methods/${encodeURIComponent(method)}`,
      {
        enabled: input.enabled,
        store_id: input.storeId ?? null,
        min_amount: input.minAmount,
        max_amount: input.maxAmount,
      },
    );
    if (response.status !== 200) throw failure(response, "method setting");
  }

  /** Removes one store's setting of a method, so the store follows the merchant-wide setting again. */
  async clearMethod(
    provider: string,
    method: string,
    storeId: string,
  ): Promise<void> {
    const response = await this.call(
      "DELETE",
      `${this.base}/gateways/${encodeURIComponent(provider)}/methods/${encodeURIComponent(method)}?store_id=${encodeURIComponent(storeId)}`,
    );
    if (response.status !== 200) throw failure(response, "method setting");
  }

  /** The merchant's payments, newest first, for the history screen. `from` and `to` are instants. */
  async listPayments(q: { from?: Date; to?: Date; status?: string; cursor?: string; limit: number }): Promise<PayPage<PayPaymentRow>> {
    const params = new URLSearchParams({ merchant_id: this.merchantId, order: "desc", limit: String(q.limit) });
    if (q.from) params.set("created_from", q.from.toISOString());
    if (q.to) params.set("created_to", q.to.toISOString());
    if (q.status) params.set("status", q.status);
    if (q.cursor) params.set("cursor", q.cursor);
    const response = await this.call("GET", `/payments?${params}`);
    if (response.status !== 200) throw failure(response, "payment list");
    const rows = page<PayPaymentRow>(response.body);
    // A row Pay sent half-filled is left out, and a missing refund list is an empty one, so one bad row never fails the page.
    return { ...rows, data: rows.data.filter((p) => p && typeof p.payment_id === "string" && typeof p.reference === "string" && typeof p.created_at === "string").map((p) => ({ ...p, refunds: Array.isArray(p.refunds) ? p.refunds : [] })) };
  }

  /** The merchant's refunds, oldest first; `pending_manual` is the queue staff work through. */
  async listRefunds(q: { status?: string; mode?: "provider" | "manual"; order?: "asc" | "desc"; cursor?: string; limit: number }): Promise<PayPage<PayRefundRow>> {
    const params = new URLSearchParams({ merchant_id: this.merchantId, limit: String(q.limit) });
    if (q.status) params.set("status", q.status);
    if (q.mode) params.set("mode", q.mode);
    if (q.order) params.set("order", q.order);
    if (q.cursor) params.set("cursor", q.cursor);
    const response = await this.call("GET", `/refunds?${params}`);
    if (response.status !== 200) throw failure(response, "refund list");
    const rows = page<PayRefundRow>(response.body);
    return { ...rows, data: rows.data.filter((r) => r && typeof r.refund_id === "string" && typeof r.payment?.reference === "string") };
  }

  /** Asks Pay to refund (part of) a paid payment. The key makes a double click one refund. */
  async requestRefund(paymentId: string, input: { amount: number; reason: string }, key: string): Promise<void> {
    assertRupiah(input.amount, "Refund amount");
    const response = await this.call("POST", `/payments/${encodeURIComponent(paymentId)}/refunds`, { amount: input.amount, reason: input.reason.slice(0, 200) }, `studio-refund:${key}`);
    if (response.status !== 200 && response.status !== 201) throw failure(response, "refund");
  }

  /** Staff returned a manual refund outside Servana. The note holds a reference, never an account number. */
  async completeRefund(refundId: string, input: { note: string; actorName: string }, key: string): Promise<void> {
    const response = await this.call("POST", `/refunds/${encodeURIComponent(refundId)}/complete`, { note: input.note, actor_name: input.actorName }, `studio-refund-done:${key}`);
    if (response.status !== 200) throw failure(response, "refund completion");
  }

  /** A Rp 10.000 sandbox charge outside any payment, to prove the gateway works. */
  async startTest(provider: string): Promise<PayTest> {
    const response = await this.call(
      "POST",
      `${this.base}/gateways/${encodeURIComponent(provider)}/tests`,
    );
    if (response.status !== 201) throw failure(response, "test");
    const data = obj(response.body);
    if (
      typeof data.test_id !== "string" ||
      !data.instruction ||
      typeof data.instruction !== "object"
    )
      throw unknownShape();
    return data as unknown as PayTest;
  }

  async checkTest(provider: string, testId: string): Promise<PayTestState> {
    const response = await this.call(
      "GET",
      `${this.base}/gateways/${encodeURIComponent(provider)}/tests/${encodeURIComponent(testId)}`,
    );
    if (response.status !== 200) throw failure(response, "test check");
    const state = text(obj(response.body).state);
    if (!state) throw unknownShape();
    return state as PayTestState;
  }
}
