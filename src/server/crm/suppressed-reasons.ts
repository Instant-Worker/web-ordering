/*
 * Every reason CRM writes to crm_messages.suppressed_reason. Each writer is typed with it, so a new
 * reason cannot be written without being added here, and Studio's labels (SUPPRESSED_REASONS) must
 * name every one (#562).
 */
export const SUPPRESSED_REASON_CODES = [
  "no_consent",
  // The guest replied STOP SEMUA on WhatsApp: account messages (struk, poin, level) are held (#625).
  "account_stopped",
  "no_address",
  "customer_inactive",
  "template_not_approved",
  "voucher_unavailable",
  "campaign_cancelled",
  "promo_cap",
  "customer_erased",
  "email_bounced",
  "email_complained",
  "promo_expired",
  // A test customer's address that is not on the owner's test list (ADR-079).
  "test_customer",
  // An email promo to an address the guest never confirmed (ADR-080, ADR-082).
  "email_unconfirmed",
  // A WhatsApp promo to a number that did not write to us in the last 90 days: the ban guard (ADR-071).
  "not_messaged_first",
] as const;

export type SuppressedReason = (typeof SUPPRESSED_REASON_CODES)[number];
