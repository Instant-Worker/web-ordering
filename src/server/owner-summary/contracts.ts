/** Outcomes of an inbound WhatsApp message. */
export type InboundOutcome =
  | "unrecognised"
  | "other_channel"
  | "not_customer"
  | "not_keyword"
  | "promo_stopped"
  | "summary_activated"
  | "duplicate"
  | "unauthorized"
  | "ignored"
  | "not_configured"
  | "activated"
  | "not_locked"
  | "ambiguous"
  | "unknown_merchant"
  | "unavailable";

/** Decision returned by `decide`. */
export interface Decision {
  outcome: InboundOutcome;
  merchantId: string | null;
  recipientId: string | null;
  stopped?: { merchantId: string; customerId: string }[];
  stoppedAccount?: { merchantId: string; customerId: string }[];
  merchantSlugs?: string[];
  senderNames?: string[];
}

/** Sender names for a merchant (fallback + per-store). */
export interface SenderNames {
  fallback: string;
  byStore: Record<string, string>;
}

/** A recipient of the owner summary. */
export interface OwnerSummaryRecipient {
  id: string;
  merchant_id: string;
  phone: string;
  status: "pending" | "active" | "declined";
  last_sent_at: Date | null;
  resend: { left: number; availableAt: Date | null };
  removed_at: Date | null;
}
