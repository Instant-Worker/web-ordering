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
 * Both sides count promos only: the numerator joins the message the event names (`purpose =
 * 'marketing'`, which also drops an opt-in confirmation, whose event names no message), and the
 * denominator is promo email that actually left. A receipt that bounces is a real problem, but it is
 * not what a promo rate is about.
 *
 * Automatic emails count as promos on both sides and wait with them: they go only with email promo
 * consent and carry the same unsubscribe footer (#540, ADR-084).
 *
 * Thresholds are half of Resend's own limit (bounce 4%, complaint 0.08%). A complaint *rate* is noise
 * until a thousand sends — one complaint in fifty emails is 2% — so the count decides first and each
 * rate has its own floor.
 */
export const EMAIL_PAUSE_WINDOW_HOURS = 24;
export const EMAIL_PAUSE_BOUNCE_RATE = 0.02;
export const EMAIL_PAUSE_COMPLAINT_RATE = 0.0005;
/** Below this many promo emails a bounce rate says nothing. */
export const EMAIL_PAUSE_MIN_SENT = 50;
/** Below this many, one complaint is over the rate by rounding; only the count speaks. */
export const EMAIL_PAUSE_COMPLAINT_MIN_SENT = 2_000;
export const EMAIL_PAUSE_COMPLAINTS = 3;

/** The window's numbers for one merchant. */
export interface EmailPromoHealth {
  sent: number;
  bounces: number;
  complaints: number;
}

/** A promo email or an automatic one, on `crm_messages` under the given alias. */
const promoEmail = (alias: string) => sql<boolean>`(${sql.ref(`${alias}.purpose`)} = 'marketing' OR ${sql.ref(`${alias}.automation_id`)} IS NOT NULL)`;

const windowStart = (now: Date) => new Date(now.getTime() - EMAIL_PAUSE_WINDOW_HOURS * 3_600_000);

/** Promo email that left in the window, per merchant. */
function sends(db: CrmConn, from: Date, only: string[] | null) {
  let q = db
    .selectFrom("crm_messages")
    .select(["merchant_id", sql<string>`count(*)`.as("n")])
    .where("channel", "=", "email")
    .where(promoEmail("crm_messages"))
    .where("sent_at", ">=", from)
    .groupBy("merchant_id");
  if (only) q = q.where("merchant_id", "in", only);
  return q.execute();
}

/** Refusals Resend reported in the window, per merchant, promos only. */
function refusals(db: CrmConn, from: Date, only: string[] | null) {
  let q = db
    .selectFrom("crm_email_events as e")
    .innerJoin("crm_messages as m", "m.id", "e.message_id")
    .select([
      sql<string>`e.merchant_id`.as("merchant_id"),
      sql<string>`count(*) filter (where e.event_type = 'email.complained')`.as("complaints"),
      sql<string>`count(*) filter (where e.event_type = 'email.bounced' and e.outcome = 'suppressed')`.as("bounces"),
    ])
    .where("e.received_at", ">=", from)
    // The send must be inside the window too: a bounce on a promo sent before it would count above a
    // denominator that never counted that send (Hermes on #678).
    .where("m.sent_at", ">=", from)
    .where("e.event_type", "in", ["email.complained", "email.bounced"])
    .where(promoEmail("m"))
    .groupBy("e.merchant_id");
  if (only) q = q.where("e.merchant_id", "in", only);
  return q.execute();
}

/** Both sides of the rate, merged. A merchant that only refused appears with no sends. */
async function health(db: CrmConn, now: Date, only: string[] | null): Promise<Map<string, EmailPromoHealth>> {
  const from = windowStart(now);
  const [sent, refused] = await Promise.all([sends(db, from, only), refusals(db, from, only)]);
  const out = new Map<string, EmailPromoHealth>();
  for (const row of sent) out.set(row.merchant_id, { sent: Number(row.n), bounces: 0, complaints: 0 });
  for (const row of refused) {
    const h = out.get(row.merchant_id) ?? { sent: 0, bounces: 0, complaints: 0 };
    out.set(row.merchant_id, { ...h, bounces: Number(row.bounces), complaints: Number(row.complaints) });
  }
  return out;
}

const overThreshold = (h: EmailPromoHealth) =>
  h.complaints >= EMAIL_PAUSE_COMPLAINTS ||
  (h.sent >= EMAIL_PAUSE_MIN_SENT && h.bounces / h.sent > EMAIL_PAUSE_BOUNCE_RATE) ||
  (h.sent >= EMAIL_PAUSE_COMPLAINT_MIN_SENT && h.complaints / h.sent > EMAIL_PAUSE_COMPLAINT_RATE);

/** Merchants whose email promos wait now: only those with a promo queued, so a tick reads little. */
export async function pausedEmailPromoMerchants(db: CrmConn, now: Date): Promise<string[]> {
  const queued = await db
    .selectFrom("crm_messages")
    .select("merchant_id")
    .distinct()
    .where("status", "=", "queued")
    .where("channel", "=", "email")
    .where(promoEmail("crm_messages"))
    .execute();
  const merchants = queued.map((r) => r.merchant_id);
  if (!merchants.length) return [];
  const rows = await health(db, now, merchants);
  return merchants.filter((id) => {
    const h = rows.get(id);
    return h !== undefined && overThreshold(h);
  });
}

/** The window's numbers when this merchant's email promos are paused, else null. */
export async function emailPromoPaused(db: CrmConn, merchantId: string, now: Date): Promise<EmailPromoHealth | null> {
  const h = (await health(db, now, [merchantId])).get(merchantId);
  return h !== undefined && overThreshold(h) ? h : null;
}
