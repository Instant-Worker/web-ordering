/*
 * The provider-neutral payment contract (docs/ARCHITECTURE.md, ADR-034). Ordering and payment code
 * depends on this file only; each gateway (Midtrans today) implements it in its own adapter, which is
 * the only code that knows the gateway's request and response shapes. Money is integer rupiah here;
 * an adapter converts to its gateway's representation at its own boundary.
 */

/** A code from `payment_methods` (qris, gopay, va_bca, ...). */
type PaymentMethodCode = string;

export interface PaymentLineItem {
  id: string;
  name: string;
  /** Integer rupiah; may be negative for a rounding line. */
  unitPriceRupiah: number;
  qty: number;
}

export interface PaymentRequest {
  /** Our payment id, sent as the gateway's order id: unique and never reused for another cart. */
  providerPaymentId: string;
  amountRupiah: number;
  currency: "IDR";
  /** Must add up to `amountRupiah`; an adapter may send one summary line when they do not. */
  items: PaymentLineItem[];
  /** The methods the guest may pay with. */
  methods: PaymentMethodCode[];
  expiryMinutes: number;
  /** Where the gateway sends the guest back after paying; null when unknown. */
  finishUrl: string | null;
  customer: { firstName: string | null; phone: string | null } | null;
  /** Only for a card payment (PAY-14). Held in memory for the one call to the gateway; never stored or logged. */
  card?: GuestCard;
}

/** What a guest typed into the card form. It never leaves memory except in the call that charges it (docs/security/card-payments.md). */
export interface GuestCard {
  number: string;
  /** MMYY. */
  expiry: string;
  cvv: string;
  holderName: string;
  email: string;
  phone: string;
  address: string;
  city: string;
  state: string;
  postalCode: string;
  /** Two capital letters. */
  country: string;
}

export interface CheckoutSession {
  providerPaymentId: string;
  /** What the browser opens the gateway's payment page with (a Snap token). */
  token: string;
  /** The same payment page as a plain link, for when the gateway's script cannot load. */
  redirectUrl: string;
}

/**
 * The gateway's verdict on a payment, in our words:
 * - `paid`: final and accepted (Midtrans: settlement, or capture with fraud status accept);
 * - `pending`: waiting for the guest; `review`: paid but held for a fraud review;
 * - `failed`, `cancelled`, `expired`: over, no money taken;
 * - `not_found`: the gateway has no transaction yet (the guest never picked a method);
 * - `other`: a state this contract does not act on (refunds, chargebacks), left for an operator.
 */
export type ProviderPaymentState = "paid" | "pending" | "review" | "failed" | "cancelled" | "expired" | "not_found" | "other";

export interface ProviderPaymentStatus {
  providerPaymentId: string;
  state: ProviderPaymentState;
  transactionId: string | null;
  /** Integer rupiah, or null when the gateway did not say. */
  grossAmountRupiah: number | null;
  /** The method actually used, mapped to `payment_methods.code` when known. */
  methodCode: PaymentMethodCode | null;
  paymentType: string | null;
  rawStatus: string | null;
  fraudStatus: string | null;
}

/** A QR the cashier shows on the counter for the guest to scan (QRIS), for one exact amount. */
export interface QrisChargeRequest {
  /** Our payment id, sent as the gateway's order id. */
  providerPaymentId: string;
  amountRupiah: number;
  currency: "IDR";
  expiryMinutes: number;
}

export interface QrisCharge {
  providerPaymentId: string;
  /** The QRIS payload to draw as a QR code. Not a secret: anyone who scans it pays this payment. */
  qrString: string;
  /**
   * The gateway's own id for the charge, when it cannot be found again from our payment id (Singapay).
   * The caller keeps it and passes it back to getStatus. Null for a gateway that looks up by our id.
   */
  providerTransactionId?: string | null;
}

/** Gives a settled payment's money back to the guest (#489, ADR-074). */
export interface RefundRequest {
  /** Our payment id, the gateway's order id. */
  providerPaymentId: string;
  amountRupiah: number;
  /** Why, as the gateway may show it to the merchant. */
  reason: string;
  /** Our refund row's id: the same key on a retry asks for the same refund, never a second one. */
  idempotencyKey: string;
}

/**
 * What the gateway did: `refunded` (the money goes back), `cancelled` (a payment not yet settled was
 * voided, so no money moves), or `refused` (it cannot be done through the API: the method has no
 * refund, the account is not allowed, or the transaction is in the wrong state). `raw` is the
 * gateway's answer with its secrets removed, kept for audit.
 */
export interface RefundResult {
  outcome: "refunded" | "cancelled" | "refused";
  providerRef: string | null;
  message: string | null;
  raw: unknown;
}

export interface PaymentProvider {
  readonly provider: string;
  createCheckout(input: PaymentRequest): Promise<CheckoutSession>;
  /** `providerTransactionId` is the `QrisCharge` one; a gateway that looks up by our id ignores it. */
  getStatus(providerPaymentId: string, providerTransactionId?: string | null): Promise<ProviderPaymentStatus>;
  /**
   * Optional capability: like getStatus, but the gateway itself is asked now instead of a stored answer (the guest's
   * "Saya sudah bayar"). A gateway without it answers with getStatus. Paid only on the answer, never on the guest's word.
   */
  refreshStatus?(providerPaymentId: string, providerTransactionId?: string | null): Promise<ProviderPaymentStatus>;
  /**
   * Optional capability: a QRIS charge whose QR the counter shows (#154). A gateway without it
   * cannot take QRIS at the counter. The charge is paid only when getStatus or a verified
   * notification says so, never from this answer.
   */
  createQrisCharge?(input: QrisChargeRequest): Promise<QrisCharge>;
  /** Optional capability: ends an unpaid charge. Answers the status after the attempt. */
  cancel?(providerPaymentId: string): Promise<ProviderPaymentStatus>;
  /**
   * Optional capability: gives a settled payment back, or voids one the gateway has not settled yet,
   * whichever the gateway allows for it. Throws a retryable PaymentProviderError when the gateway does
   * not answer, since the refund may or may not have happened. Without it, refunds are done by staff.
   */
  refund?(input: RefundRequest): Promise<RefundResult>;
}

/** A gateway call that failed. `retryable` says whether trying again can help. */
export class PaymentProviderError extends Error {
  constructor(
    message: string,
    readonly retryable: boolean,
    readonly detail?: unknown,
  ) {
    super(message);
    this.name = "PaymentProviderError";
  }
}

/** Checks the amount rule every provider shares: a positive whole number of rupiah. */
export function assertRupiah(amount: number, label = "Payment amount"): void {
  if (!Number.isSafeInteger(amount) || amount <= 0) throw new PaymentProviderError(`${label} must be a positive integer rupiah value`, false);
}
