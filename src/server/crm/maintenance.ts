import { sql } from "kysely";
import type { CrmConn } from "./db";
import { purgeGuestSessions, purgeOtps } from "./guest";
import { purgeMemberTokens } from "./members";
import { dispatchEmailOptIns, purgeEmailOptIns } from "./email-optin";
import { emailPublicBaseUrl } from "./email-envelope";
import { unsubscribeSecret } from "./unsubscribe-token";
import { pruneEmailEvents } from "./email-events";
import type { EmailSenderLookup, SenderNamesLookup, TestListLookup } from "./contracts";
import { dispatchDueMessages, runDueCampaigns, runScheduledAutomations, type MessageSender } from "./messaging";
import { expireStaleReviewInvites, runDueReviewInvites } from "./review-invite";
import { expirePoints, releaseExpiredHolds } from "./points";
import { reevaluateAllTiers } from "./program";
import { computeAffinities } from "./recommendations";
import { refreshSuggestions } from "./suggestions";
import { expireVouchers, releaseExpiredVoucherHolds } from "./vouchers";
import type { WhatsAppGuard } from "./wa-sender-state";
import { captureServerError } from "@/server/telemetry/posthog";

export interface MaintenanceReport {
  releasedPointHolds: number;
  releasedVoucherHolds: number;
  expiredPoints: number;
  expiredVouchers: number;
  campaignsRun: number;
  campaignMessages: number;
  automationMessages: number;
  sent: number;
  failed: number;
  /** Messages kept in the queue until staff finish their set-up (a WhatsApp template without a provider id). */
  waiting: number;
  /** Sent messages whose delivery status was asked for, and how many of them changed. */
  nightlyMerchants: number;
  /** Steps that failed this run, by name; the rest still ran. */
  errors: string[];
}

/** Hours between two recomputes of tiers and recommendation scores for a merchant. */
const NIGHTLY_EVERY_HOURS = 20;

/**
 * Everything CRM does on a clock. Each step is idempotent and bounded, so the scheduler can call
 * this every minute and two overlapping calls do no harm.
 */
export async function runCrmMaintenance(
  db: CrmConn,
  sender: MessageSender | null,
  now = new Date(),
  senderNames?: SenderNamesLookup,
  emailSender?: EmailSenderLookup,
  whatsAppGuard: WhatsAppGuard | null = null,
  testList?: TestListLookup,
  emailBudget?: { limit: number; reserve: number },
): Promise<MaintenanceReport> {
  const errors: string[] = [];
  // Each step stands alone: one that fails is reported and the others still run, so a broken
  // campaign never stops message delivery or point expiry for every merchant.
  const step = async <T,>(name: string, fallback: T, run: () => Promise<T>): Promise<T> => {
    try {
      return await run();
    } catch (error) {
      console.error(`CRM maintenance step ${name} failed`, error);
      captureServerError(error, { service: "crm", tags: { job: "crm_tick", step: name } });
      errors.push(`${name}: ${error instanceof Error ? error.message.slice(0, 200) : "failed"}`);
      return fallback;
    }
  };
  const releasedPointHolds = await step("release_point_holds", 0, () => releaseExpiredHolds(db, now));
  const releasedVoucherHolds = await step("release_voucher_holds", 0, () => releaseExpiredVoucherHolds(db, now));
  const expiredPoints = await step("expire_points", 0, () => expirePoints(db, now));
  const expiredVouchers = await step("expire_vouchers", 0, () => expireVouchers(db, now));
  const campaigns = await step("campaigns", { campaigns: 0, queued: 0 }, () => runDueCampaigns(db, now, senderNames));
  const automationMessages = await step("automations", 0, () => runScheduledAutomations(db, now, senderNames));
  // Google review invites (#406, ADR-094): decided one hour after the rating, closed 24 hours after it.
  await step("review_invites", 0, () => runDueReviewInvites(db, now, senderNames));
  await step("review_invites_expire", 0, () => expireStaleReviewInvites(db, now));
  const delivery = await step("dispatch", { sent: 0, failed: 0, waiting: 0 }, () => dispatchDueMessages(db, sender, now, 100, { sender: emailSender, whatsAppGuard, testList, budget: emailBudget }));
  // Confirmation emails from Poin saya (#630, ADR-080): queued by the request, sent here.
  const optIns = emailSender
    ? await step("email_optins", { sent: 0, failed: 0 }, () => dispatchEmailOptIns(db, { sender, emailSender, baseUrl: emailPublicBaseUrl(), secret: unsubscribeSecret() }, now))
    : { sent: 0, failed: 0 };
  const nightlyMerchants = await step("nightly", 0, () => runNightly(db, now));
  await step("purge_member_tokens", undefined, () => purgeMemberTokens(db, now).then(() => undefined));
  await step("purge_guest_codes", undefined, () => purgeOtps(db, now).then(() => undefined));
  await step("purge_guest_sessions", undefined, () => purgeGuestSessions(db, now).then(() => undefined));
  await step("purge_email_optins", undefined, () => purgeEmailOptIns(db, now).then(() => undefined));
  // Resend's webhook events are kept 90 days; suppressions and consent stay (#535).
  await step("purge_email_events", undefined, () => pruneEmailEvents(db, now).then(() => undefined));
  return {
    releasedPointHolds,
    releasedVoucherHolds,
    expiredPoints,
    expiredVouchers,
    campaignsRun: campaigns.campaigns,
    campaignMessages: campaigns.queued,
    automationMessages,
    sent: delivery.sent + optIns.sent,
    failed: delivery.failed + optIns.failed,
    waiting: delivery.waiting,
    nightlyMerchants,
    errors,
  };
}

/** Tier windows slide and scores age, so once a day per merchant both are recomputed. */
async function runNightly(db: CrmConn, now: Date): Promise<number> {
  const cutoff = new Date(now.getTime() - NIGHTLY_EVERY_HOURS * 3_600_000);
  // Claim merchants up front so a second worker skips them.
  const claimed = await db
    .updateTable("crm_programs")
    .set({ nightly_run_at: now })
    .where((eb) => eb.or([eb("nightly_run_at", "is", null), eb("nightly_run_at", "<", cutoff)]))
    .where(sql<boolean>`merchant_id IN (SELECT merchant_id FROM crm_programs WHERE nightly_run_at IS NULL OR nightly_run_at < ${cutoff} LIMIT 5 FOR UPDATE SKIP LOCKED)`)
    .returning("merchant_id")
    .execute();
  for (const { merchant_id: merchantId } of claimed) {
    await reevaluateAllTiers(db, merchantId, now, "expiry");
    await computeAffinities(db, merchantId, now);
    // After tiers and scores, so tonight's suggestions count today's customers.
    await refreshSuggestions(db, merchantId, now);
  }
  return claimed.length;
}
