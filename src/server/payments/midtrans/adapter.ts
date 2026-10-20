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
  type RefundRequest,
  type RefundResult,
} from "@/lib/integrations/payment-provider";
import { MIDTRANS_HOSTS, type MidtransEnvironment } from "./config";
import { methodFromMidtrans, snapPaymentCode } from "./methods";
import { parseMidtransGrossAmount, toMidtransGrossAmount, toMidtransItemPrice } from "./money";
import { redactMidtransPayload } from "./notification";
import type { MidtransHttpResponse, MidtransTransport } from "./transport";

/*
 * Midtrans Snap behind the provider-neutral PaymentProvider (ADR-034). The only module that knows
 * Midtrans request and response shapes. Assumptions from Midtrans's public docs, to confirm with the
 * merchant's sandbox account:
 * - POST {app}/snap/v1/transactions creates a Snap transaction and answers 201 with `token` and
 *   `redirect_url`; `enabled_payments` limits the rails, `expiry` sets the timeout in minutes and
 *   `callbacks.finish` is where the guest returns;
 * - GET {api}/v2/{order_id}/status returns the transaction; an order Midtrans does not know yet (the
 *   guest never picked a method) answers `status_code` "404", and an expired transaction answers
 *   HTTP 200 with `status_code` "407" and `transaction_status` "expire";
 * - both use HTTP Basic auth with the server key as user name and an empty password;
 * - an `Idempotency-Key` header makes Midtrans answer a repeated request once (docs: API headers).
 *   The order id is unique on its own, so this only helps when Midtrans honours it for Snap.
 * Counter QRIS (#154), Core API, same assumptions to confirm (QRIS must be activated on the account):
 * - POST {api}/v2/charge with `payment_type` "qris", `transaction_details`, `qris.acquirer` and
 *   `custom_expiry` answers HTTP 200 with `status_code` "201", `transaction_status` "pending" and the
 *   QR payload in `qr_string`; errors come back as HTTP 200 too, with a 4xx/5xx `status_code` in the
 *   body ("406" for an order id already used);
 * - POST {api}/v2/{order_id}/cancel answers the transaction with `transaction_status` "cancel";
 *   "412" means it can no longer be cancelled (it settled or expired), "404" that it is unknown.
 * Refund of a late payment (#489, ADR-074). ASSUMPTIONS from Midtrans's public docs (Refund Transaction,
 * Cancel Transaction), to confirm with the merchant's sandbox account before production:
 * - POST {api}/v2/{order_id}/refund with `refund_key` (our refund id, so a retry is one refund),
 *   `amount` in rupiah and `reason`; a success answers `status_code` "200" with `transaction_status`
 *   "refund" or "partial_refund" and a `refund_chargeback_id`; a refusal answers HTTP 200 with a 4xx
 *   `status_code` and `status_message` (for example "412" when the method or the transaction cannot
 *   be refunded, as with bank transfers);
 * - a card payment still in `capture` (not settled) is voided with the cancel call above instead of
 *   refunded. Which methods the merchant's account may refund (QRIS depends on the acquirer) is not
 *   known here: Midtrans answers, and a refusal is left to staff.
 */

export interface MidtransCredentials {
  environment: MidtransEnvironment;
  serverKey: string;
}

const NAME_MAX = 50;

/** The status API's `status_code` for an expired transaction (with `transaction_status` "expire"). */
const EXPIRED_STATUS_CODE = "407";

/** Midtrans's own words for a transaction, mapped to the contract's states. */
export function midtransState(transactionStatus: string | null, fraudStatus: string | null): ProviderPaymentState {
  switch (transactionStatus) {
    case "settlement":
      return "paid";
    case "capture":
      // Card captures carry a fraud verdict; only an accepted one is final. A capture with no verdict
      // waits for review like a challenged one, rather than being taken as paid.
      if (fraudStatus === "accept") return "paid";
      return fraudStatus === null || fraudStatus === "challenge" ? "review" : "failed";
    case "pending":
    case "authorize":
      return "pending";
    case "deny":
    case "failure":
      return "failed";
    case "cancel":
      return "cancelled";
    case "expire":
      return "expired";
    default:
      return "other";
  }
}

const text = (value: unknown): string | null => (typeof value === "string" && value.trim() ? value.trim() : null);

function failure(response: MidtransHttpResponse, what: string): PaymentProviderError {
  const body = response.body as Record<string, unknown> | null;
  // Midtrans lists what was wrong in error_messages; nothing else from the body is kept.
  const messages = Array.isArray(body?.error_messages) ? body.error_messages.filter((m): m is string => typeof m === "string").slice(0, 5) : [];
  const retryable = response.status >= 500 || response.status === 408 || response.status === 429;
  return new PaymentProviderError(`Midtrans ${what} answered ${response.status}${messages.length ? `: ${messages.join("; ")}` : ""}`, retryable, { status: response.status, messages });
}

export class MidtransPaymentProvider implements PaymentProvider {
  readonly provider = "midtrans";

  constructor(
    private readonly credentials: MidtransCredentials,
    private readonly transport: MidtransTransport,
  ) {
    if (!credentials.serverKey) throw new PaymentProviderError("Midtrans server key is missing", false);
  }

  private headers(idempotencyKey?: string): Record<string, string> {
    const headers: Record<string, string> = {
      accept: "application/json",
      "content-type": "application/json",
      authorization: `Basic ${Buffer.from(`${this.credentials.serverKey}:`).toString("base64")}`,
    };
    if (idempotencyKey) headers["idempotency-key"] = idempotencyKey;
    return headers;
  }

  private async call(request: Parameters<MidtransTransport>[0], what: string): Promise<MidtransHttpResponse> {
    try {
      return await this.transport(request);
    } catch (error) {
      // A timeout or a dropped connection: Midtrans may or may not have acted, so a retry is safe only by id.
      throw new PaymentProviderError(`Midtrans ${what} did not answer: ${(error as Error).message}`, true);
    }
  }

  /** The Snap `item_details`, or one summary line when the order's lines do not add up to the total. */
  static itemDetails(input: PaymentRequest) {
    const items = input.items
      .filter((item) => item.qty > 0 && item.unitPriceRupiah !== 0)
      .map((item) => ({
        id: item.id.slice(0, NAME_MAX),
        name: item.name.slice(0, NAME_MAX),
        price: toMidtransItemPrice(item.unitPriceRupiah),
        quantity: item.qty,
      }));
    const sum = items.reduce((total, item) => total + item.price * item.quantity, 0);
    if (items.length && sum === input.amountRupiah) return items;
    return [{ id: input.providerPaymentId.slice(0, NAME_MAX), name: "Pesanan", price: toMidtransItemPrice(input.amountRupiah), quantity: 1 }];
  }

  async createCheckout(input: PaymentRequest): Promise<CheckoutSession> {
    assertRupiah(input.amountRupiah);
    if (input.currency !== "IDR") throw new PaymentProviderError("Midtrans Snap is used in IDR only", false);
    const enabled = [...new Set(input.methods.map(snapPaymentCode).filter((code): code is string => code !== null))];
    if (!enabled.length) throw new PaymentProviderError("none of the chosen methods can be paid through Midtrans", false);
    if (!Number.isInteger(input.expiryMinutes) || input.expiryMinutes <= 0) throw new PaymentProviderError("expiry must be whole minutes", false);

    const body: Record<string, unknown> = {
      transaction_details: { order_id: input.providerPaymentId, gross_amount: toMidtransGrossAmount(input.amountRupiah) },
      item_details: MidtransPaymentProvider.itemDetails(input),
      enabled_payments: enabled,
      expiry: { unit: "minutes", duration: input.expiryMinutes },
    };
    if (input.finishUrl) body.callbacks = { finish: input.finishUrl };
    if (input.customer?.firstName) body.customer_details = { first_name: input.customer.firstName.slice(0, NAME_MAX) };

    const response = await this.call(
      {
        method: "POST",
        url: `${MIDTRANS_HOSTS[this.credentials.environment].app}/snap/v1/transactions`,
        headers: this.headers(input.providerPaymentId),
        body: JSON.stringify(body),
      },
      "Snap",
    );
    if (response.status !== 200 && response.status !== 201) throw failure(response, "Snap");
    const json = response.body as Record<string, unknown> | null;
    const token = text(json?.token);
    const redirectUrl = text(json?.redirect_url);
    if (!token || !redirectUrl?.startsWith("https://")) throw new PaymentProviderError("Midtrans Snap answered without a token", true);
    return { providerPaymentId: input.providerPaymentId, token, redirectUrl };
  }

  async getStatus(providerPaymentId: string): Promise<ProviderPaymentStatus> {
    const response = await this.call(
      {
        method: "GET",
        url: `${MIDTRANS_HOSTS[this.credentials.environment].api}/v2/${encodeURIComponent(providerPaymentId)}/status`,
        headers: this.headers(),
      },
      "status",
    );
    return this.readStatus(providerPaymentId, response);
  }

  async createQrisCharge(input: QrisChargeRequest): Promise<QrisCharge> {
    assertRupiah(input.amountRupiah);
    if (input.currency !== "IDR") throw new PaymentProviderError("Midtrans QRIS is charged in IDR only", false);
    if (!Number.isInteger(input.expiryMinutes) || input.expiryMinutes <= 0) throw new PaymentProviderError("expiry must be whole minutes", false);
    const response = await this.call(
      {
        method: "POST",
        url: `${MIDTRANS_HOSTS[this.credentials.environment].api}/v2/charge`,
        headers: this.headers(input.providerPaymentId),
        body: JSON.stringify({
          payment_type: "qris",
          transaction_details: { order_id: input.providerPaymentId, gross_amount: toMidtransGrossAmount(input.amountRupiah) },
          qris: { acquirer: "gopay" },
          custom_expiry: { expiry_duration: input.expiryMinutes, unit: "minute" },
        }),
      },
      "QRIS charge",
    );
    const json = (response.body ?? {}) as Record<string, unknown>;
    const statusCode = text(json.status_code);
    if (response.status !== 200 && response.status !== 201) throw failure(response, "QRIS charge");
    if (statusCode && !/^2\d\d$/.test(statusCode)) throw failure({ status: Number(statusCode) || 502, body: json }, "QRIS charge");
    if (text(json.order_id) !== input.providerPaymentId) throw new PaymentProviderError("Midtrans QRIS charge answered for another order", false);
    const qrString = text(json.qr_string);
    if (!qrString) throw new PaymentProviderError("Midtrans QRIS charge answered without a QR", true);
    return { providerPaymentId: input.providerPaymentId, qrString };
  }

  async cancel(providerPaymentId: string): Promise<ProviderPaymentStatus> {
    const response = await this.call(
      {
        method: "POST",
        url: `${MIDTRANS_HOSTS[this.credentials.environment].api}/v2/${encodeURIComponent(providerPaymentId)}/cancel`,
        headers: this.headers(),
      },
      "cancel",
    );
    const statusCode = text(((response.body ?? {}) as Record<string, unknown>).status_code);
    // Too late to cancel (it settled or expired meanwhile): the status says which.
    if (statusCode === "412") return this.getStatus(providerPaymentId);
    return this.readStatus(providerPaymentId, response);
  }

  async refund(input: RefundRequest): Promise<RefundResult> {
    assertRupiah(input.amountRupiah, "Refund amount");
    if (!input.idempotencyKey) throw new PaymentProviderError("a refund needs an idempotency key", false);
    const id = encodeURIComponent(input.providerPaymentId);
    const api = MIDTRANS_HOSTS[this.credentials.environment].api;
    const status = await this.getStatus(input.providerPaymentId);
    const captured = status.rawStatus === "capture";
    const response = await this.call(
      captured
        ? { method: "POST", url: `${api}/v2/${id}/cancel`, headers: this.headers(input.idempotencyKey) }
        : {
            method: "POST",
            url: `${api}/v2/${id}/refund`,
            headers: this.headers(input.idempotencyKey),
            body: JSON.stringify({ refund_key: input.idempotencyKey, amount: toMidtransGrossAmount(input.amountRupiah), reason: input.reason.slice(0, 255) }),
          },
      captured ? "cancel" : "refund",
    );
    const json = (response.body ?? {}) as Record<string, unknown>;
    const statusCode = text(json.status_code);
    // Midtrans did not act, or may not have: the caller must not assume either way.
    if (response.status >= 500 || response.status === 408 || response.status === 429 || (statusCode && /^5\d\d$/.test(statusCode))) {
      throw failure({ status: statusCode && /^5\d\d$/.test(statusCode) ? Number(statusCode) : response.status, body: json }, captured ? "cancel" : "refund");
    }
    const raw = redactMidtransPayload(json);
    const done = response.status === 200 && statusCode === "200" && text(json.order_id) === input.providerPaymentId;
    if (done && captured && text(json.transaction_status) === "cancel") {
      // The cancel answer may leave the transaction id out; the status read just before has it.
      return { outcome: "cancelled", providerRef: text(json.transaction_id) ?? status.transactionId, message: text(json.status_message), raw };
    }
    if (done && !captured) {
      const ref = json.refund_chargeback_id ?? json.refund_key;
      return { outcome: "refunded", providerRef: ref === undefined || ref === null ? null : String(ref), message: text(json.status_message), raw };
    }
    const messages = Array.isArray(json.error_messages) ? json.error_messages.filter((m): m is string => typeof m === "string") : [];
    return { outcome: "refused", providerRef: null, message: text(json.status_message) ?? (messages.length ? messages.join("; ") : `HTTP ${response.status}`), raw };
  }

  private readStatus(providerPaymentId: string, response: MidtransHttpResponse): ProviderPaymentStatus {
    const json = (response.body ?? {}) as Record<string, unknown>;
    const statusCode = text(json.status_code);
    const empty = { providerPaymentId, transactionId: null, grossAmountRupiah: null, methodCode: null, paymentType: null, rawStatus: null, fraudStatus: null };
    if (response.status === 404 || statusCode === "404") return { ...empty, state: "not_found" };
    if (response.status !== 200) throw failure(response, "status");
    // Midtrans puts HTTP-like codes in the body too. "407" is an expired transaction, not an error: it
    // is a state like any other. Any other 4xx or 5xx there is an error, not a transaction.
    const expired = statusCode === EXPIRED_STATUS_CODE;
    if (statusCode && !expired && !/^2\d\d$/.test(statusCode)) {
      throw failure({ status: Number(statusCode) || 502, body: json }, "status");
    }
    const orderId = text(json.order_id);
    if (orderId !== providerPaymentId) throw new PaymentProviderError(`Midtrans status answered for another order (${orderId ?? "none"})`, false);
    const rawStatus = expired ? "expire" : text(json.transaction_status);
    const fraudStatus = text(json.fraud_status);
    return {
      providerPaymentId,
      state: midtransState(rawStatus, fraudStatus),
      transactionId: text(json.transaction_id),
      grossAmountRupiah: parseMidtransGrossAmount(json.gross_amount),
      methodCode: methodFromMidtrans(json),
      paymentType: text(json.payment_type),
      rawStatus,
      fraudStatus,
    };
  }
}
