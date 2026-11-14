/*
 * The gateway contract (docs/prd/payment-service.md section 6). Each gateway implements it in its own
 * folder under src/adapters and is the only code that knows that gateway's request and response
 * shapes. Money is integer rupiah here; an adapter converts at its own boundary. An adapter states
 * what it can do (capabilities); Pay refuses what it cannot before calling the gateway.
 */

export type PaymentInstruction =
  | { kind: "qr_string"; value: string; expires_at?: string }
  | { kind: "va_number"; bank: string; number: string; expires_at: string }
  | { kind: "redirect_url"; url: string; /** The same payment opened in the wallet app, when the gateway gives one. */ app_url?: string; expires_at?: string }
  | { kind: "snap_token"; token: string; client_key: string }
  | { kind: "deeplink"; url: string }
  /** The gateway sent the payment request to the payer's wallet app (OVO): nothing to open, the payer approves it there. */
  | { kind: "app_push"; wallet: string; expires_at?: string }
  /** A card payment the gateway is settling (no 3-D Secure step): nothing to open, the payer waits for the result. */
  | { kind: "card_processing" }
  | { kind: "payment_code"; code: string; outlet: string; expires_at: string }
  | { kind: "cashier" };

export interface MethodCap {
  /** Servana method code: qris, va_bca, ewallet_gopay, card, retail_alfamart, ... */
  method: string;
  minAmount?: number;
  maxAmount?: number;
  /** The longest time a charge can wait for payment on this method, in seconds. */
  maxExpirySeconds?: number;
}

export interface ProviderCapabilities {
  methods: MethodCap[];
  /** `api`: the gateway can cancel; `expire_only`: it only lets the charge expire; `none`: neither. */
  cancel: "api" | "expire_only" | "none";
  refund: { full: boolean; partial: boolean; unsupportedMethods: string[] };
  webhookAuth: "hmac" | "shared_token" | "signature_key_hash";
  /** Can a payment still arrive after the charge expired (Pay then auto-cancels and refunds it). */
  lateSettlement: boolean;
}

export interface ProviderConfig {
  environment: "sandbox" | "live";
  config: Record<string, unknown>;
}

/**
 * A card, held in memory for the one gateway call and then dropped. It is never written to the database, an event,
 * a log or the idempotency hash; Pay's API takes it only on `POST /v1/payments` with method `card`.
 */
export interface CardInput {
  number: string;
  /** MMYY. */
  expiry: string;
  cvv: string;
  holderName: string;
  holderEmail: string;
  billing: { name: string; email: string; phone: string; address: string; city: string; state: string; postalCode: string; /** Two letters. */ country: string };
}

export interface ChargeInput {
  /** Made by Pay, unique, never reused for another charge. */
  providerRef: string;
  method: string;
  amount: number;
  /** When the gateway should expire the charge: Pay's `accept_until`, not the time the guest sees. */
  expireAt: Date;
  description: string | null;
  /** What the client sent with the payment. An adapter reads only the keys it needs (e-wallet: `customer_phone`). */
  metadata: Record<string, string>;
  idempotencyKey: string;
  /** Only for method `card`; see CardInput. */
  card?: CardInput;
}

export interface ChargeResult {
  instruction: PaymentInstruction;
  providerFee: number | null;
  /** The gateway's own id for the charge, when it has one and needs it for later lookups. */
  providerTxnId?: string | null;
}

export type ChargeState = "pending" | "paid" | "failed" | "expired" | "cancelled" | "not_found";

export interface ChargeSnapshot {
  providerRef: string;
  state: ChargeState;
  /** What the gateway says arrived, integer rupiah. */
  paidAmount: number | null;
  /** The gateway's own payment time, when it gives one we trust. */
  paidAt: Date | null;
  providerFee: number | null;
}

export interface RefundInput {
  providerRef: string;
  /** The gateway's own id of the charge, for gateways that refund by it. */
  providerTxnId?: string | null;
  amount: number;
  reason: string;
  /** Our refund id: the same key on a retry asks for the same refund. */
  idempotencyKey: string;
}

export interface RefundResult {
  outcome: "succeeded" | "pending" | "refused";
  providerRefundRef: string | null;
  message: string | null;
}

/** Why a gateway refused a charge when the fault is in what the payer asked for, not in the gateway: Pay answers 422 for these. */
export type ProviderRefusal = "amount_too_low" | "amount_too_high" | "phone_invalid";

/** A gateway call that failed. `retryable` says whether trying again can help. */
export class ProviderError extends Error {
  constructor(
    message: string,
    readonly retryable: boolean,
    /** The gateway may have taken the money although no usable answer came back (a card charge that timed out). Never retried; Pay records the attempt for reconciliation instead of rolling it back. */
    readonly outcomeUnknown = false,
    /** Set when the gateway refused because of the amount or the phone number, so Pay can tell the client which. */
    readonly refusal?: ProviderRefusal,
  ) {
    super(message);
    this.name = "ProviderError";
  }
}

/** The gateway refused the card itself (declined, invalid, not enough funds): final, and not a fault of the gateway. */
export class CardDeclinedError extends ProviderError {
  constructor(message: string) {
    super(message, false);
    this.name = "CardDeclinedError";
  }
}

export interface ProviderAdapter {
  readonly id: string;
  capabilities(cfg: ProviderConfig): ProviderCapabilities;
  createCharge(cfg: ProviderConfig, input: ChargeInput): Promise<ChargeResult>;
  /** `hint.providerTxnId` is what `createCharge` returned, for gateways that look a charge up by their own id. */
  getCharge(cfg: ProviderConfig, providerRef: string, hint?: { providerTxnId: string | null; /** The Servana method of the charge (qris, va_bca, ...), for gateways that look each method up differently. */ method?: string }): Promise<ChargeSnapshot>;
  /** Only called when `capabilities().cancel === "api"`. */
  cancelCharge?(cfg: ProviderConfig, providerRef: string): Promise<ChargeSnapshot>;
  /** Only called when the capabilities allow the refund. */
  refund?(cfg: ProviderConfig, input: RefundInput): Promise<RefundResult>;
}

export type AdapterRegistry = Record<string, ProviderAdapter>;
