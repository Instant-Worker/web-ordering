import { sql } from "kysely";
import type { CrmConn } from "./db";

/*
 * Auto-pause for email promos (#674, ADR-083). Resend judges the account by rate, not one address, and
 * every merchant sends from `CRM_EMAIL_FROM`: a promo that keeps hitting dead or hostile inboxes costs
 * the domain that also carries receipts and account email. So a merchant whose last day of promo email
 * refused too much stops sending promos; receipts, account email and opt-in confirmations are untouched.
 *
 * Read from the events, never stored: the pause is a function of the last 24 hours, so it ends by
 * itself, with no timer and no state to keep in sync.
 *
 * Thresholds are half of Resend's own limit (bounce 4%, complaint 0.08%). A complaint *rate* is noise on
 * a small send — one complaint in 50 emails is 2% — so the count decides first.
 */
export const EMAIL_PAUSE_WINDOW_HOURS = 24;
export const EMAIL_PAUSE_BOUNCE_RATE = 0.02;
export const EMAIL_PAUSE_COMPLAINT_RATE = 0.0005;
/** Below this many promo emails in the window a rate says nothing; only the complaint count speaks. */
export const EMAIL_PAUSE_MIN_SENT = 50;
export const EMAIL_PAUSE_COMPLAINTS = 3;

/** The window's numbers for one merchant. */
export interface EmailPromoHealth {
  sent: number;
  bounces: number;
  complaints: number;
}

const windowStart = (now: Date) => new Date(now.getTime() - EMAIL_PAUSE_WINDOW_HOURS * 3_600_000);

/**
 * Promo emails sent, permanently bounced and complained about per merchant in the window: one query
 * for every merchant, so a tick asks the database once. The denominator is what actually left
 * (`sent_at`), the numerator the events Resend reported; a soft bounce is not a refusal.
 */
function healthRows(db: CrmConn, now: Date) {
  const since = windowStart(now);
  return db
    .selectFrom("crm_email_events as e")
    .select([
      "e.merchant_id as merchant_id",
      sql<string>`count(*) filter (where e.event_type = 'email.complained')`.as("complaints"),
      sql<string>`count(*) filter (where e.event_type = 'email.bounced' and e.outcome = 'suppressed')`.as("bounces"),
      sql<string>`(
        select count(*) from crm_messages s
        where s.merchant_id = e.merchant_id and s.channel = 'email' and s.purpose = 'marketing'
          and s.sent_at >= ${since}
      )`.as("sent"),
    ])
    .where("e.merchant_id", "is not", null)
    .where("e.received_at", ">=", since)
    .where("e.event_type", "in", ["email.complained", "email.bounced"])
    .groupBy("e.merchant_id");
}

const toHealth = (row: { complaints: string; bounces: string; sent: string }): EmailPromoHealth => ({
  complaints: Number(row.complaints),
  bounces: Number(row.bounces),
  sent: Number(row.sent),
});

const overThreshold = (h: EmailPromoHealth) =>
  h.complaints >= EMAIL_PAUSE_COMPLAINTS ||
  (h.sent >= EMAIL_PAUSE_MIN_SENT && (h.complaints / h.sent > EMAIL_PAUSE_COMPLAINT_RATE || h.bounces / h.sent > EMAIL_PAUSE_BOUNCE_RATE));

/** Merchants whose email promos wait now. */
export async function pausedEmailPromoMerchants(db: CrmConn, now: Date): Promise<string[]> {
  const rows = await healthRows(db, now).execute();
  return rows.filter((r) => overThreshold(toHealth(r))).map((r) => r.merchant_id as string);
}

/** The window's numbers when this merchant's email promos are paused, else null. */
export async function emailPromoPaused(db: CrmConn, merchantId: string, now: Date): Promise<EmailPromoHealth | null> {
  const row = await healthRows(db, now).where("e.merchant_id", "=", merchantId).executeTakeFirst();
  if (!row) return null;
  const health = toHealth(row);
  return overThreshold(health) ? health : null;
}
