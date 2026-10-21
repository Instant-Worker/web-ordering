import type { NextRequest } from "next/server";
import { runCrmTick } from "@/server/crm-bridge";
import { cronAuthorized } from "@/server/crm-bridge/cron";
import { getDb } from "@/server/db/client";
import { isFlagEnabled, systemActor, trackServer } from "@/server/telemetry/posthog";

const CRM_JOB = systemActor("crm");

// Runs CRM background work (ADR-019): the order relay, point holds and expiry, campaigns,
// automations, message delivery and the nightly scores. A scheduler calls it every minute with
// `Authorization: Bearer $CRM_CRON_SECRET`; overlapping calls are safe.
export const dynamic = "force-dynamic";

export async function POST(request: NextRequest) {
  if (!cronAuthorized(request.headers.get("authorization"), process.env.CRM_CRON_SECRET)) {
    return new Response(null, { status: 404 });
  }
  // PostHog's `crm-background-jobs` flag pauses the tick without a redeploy (docs/TELEMETRY.md).
  if (!(await isFlagEnabled("crm-background-jobs", CRM_JOB))) {
    trackServer("crm.tick_skipped", { reason: "flag_off" }, CRM_JOB);
    return Response.json({ skipped: "crm-background-jobs is off" });
  }
  const report = await runCrmTick(getDb());
  trackServer(
    "crm.tick_completed",
    {
      relayed: report.relay.applied,
      relay_failed: report.relay.failed,
      released_point_holds: report.releasedPointHolds,
      released_voucher_holds: report.releasedVoucherHolds,
      expired_points: report.expiredPoints,
      expired_vouchers: report.expiredVouchers,
      campaigns_run: report.campaignsRun,
      campaign_messages: report.campaignMessages,
      automation_messages: report.automationMessages,
      sent: report.sent,
      failed: report.failed,
      waiting: report.waiting,
      status_checked: report.statusChecked,
      status_updated: report.statusUpdated,
      nightly_merchants: report.nightlyMerchants,
      owner_summaries_built: report.ownerSummary.built,
      owner_summaries_sent: report.ownerSummary.sent,
      failed_steps: report.errors.length,
    },
    CRM_JOB,
  );
  // A failed step answers 500 so the scheduler's alerting sees it; the other steps still ran.
  return Response.json(report, { status: report.errors.length ? 500 : 200 });
}
