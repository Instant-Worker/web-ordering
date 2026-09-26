import { sql } from "kysely";
import type { CrmConn } from "./db";
import { purgeMemberTokens } from "./members";
import { dispatchDueMessages, runDueCampaigns, runScheduledAutomations, type MessageSender } from "./messaging";
import { expirePoints, releaseExpiredHolds } from "./points";
import { reevaluateAllTiers } from "./program";
import { computeAffinities } from "./recommendations";
import { expireVouchers, releaseExpiredVoucherHolds } from "./vouchers";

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
  nightlyMerchants: number;
}

/** Hours between two recomputes of tiers and recommendation scores for a merchant. */
const NIGHTLY_EVERY_HOURS = 20;

/**
 * Everything CRM does on a clock. Each step is idempotent and bounded, so the scheduler can call
 * this every minute and two overlapping calls do no harm.
 */
export async function runCrmMaintenance(db: CrmConn, sender: MessageSender | null, now = new Date()): Promise<MaintenanceReport> {
  const releasedPointHolds = await releaseExpiredHolds(db, now);
  const releasedVoucherHolds = await releaseExpiredVoucherHolds(db, now);
  const expiredPoints = await expirePoints(db, now);
  const expiredVouchers = await expireVouchers(db, now);
  const campaigns = await runDueCampaigns(db, now);
  const automationMessages = await runScheduledAutomations(db, now);
  const delivery = await dispatchDueMessages(db, sender, now);
  const nightlyMerchants = await runNightly(db, now);
  await purgeMemberTokens(db, now);
  return {
    releasedPointHolds,
    releasedVoucherHolds,
    expiredPoints,
    expiredVouchers,
    campaignsRun: campaigns.campaigns,
    campaignMessages: campaigns.queued,
    automationMessages,
    sent: delivery.sent,
    failed: delivery.failed,
    nightlyMerchants,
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
  }
  return claimed.length;
}
