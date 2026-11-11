import type { NextRequest } from "next/server";
import { getOrderInterpreter } from "@/server/ai/order-agent";
import { runCrmTick } from "@/server/crm-bridge";
import { cronAuthorized } from "@/server/crm-bridge/cron";
import { configuredSender } from "@/server/crm/messaging";
import { getDb } from "@/server/db/client";
import { refreshDueMenuBooks } from "@/server/order/wa/menu-book-store";
import { pruneWaOrderMessages, runWaOrderQueue } from "@/server/order/wa/queue";
import { getObjectStorage } from "@/server/storage/object-storage";
import { captureServerError, isFlagEnabled, systemActor, trackServer, withServerSpan } from "@/server/telemetry/posthog";

const CRM_JOB = systemActor("crm");

export const dynamic = "force-dynamic";

export async function POST(request: NextRequest) {
  if (!cronAuthorized(request.headers.get("authorization"), process.env.CRM_CRON_SECRET)) return new Response(null, { status: 404 });
  const db = getDb();
  const startedAt = Date.now();
  const errors: string[] = [];
  const crmOn = await isFlagEnabled("crm-background-jobs", CRM_JOB);
  let report: Awaited<ReturnType<typeof runCrmTick>> | null = null;
  if (crmOn) {
    try {
      report = await withServerSpan("crm.background_tick", () => runCrmTick(db));
    } catch (error) {
      captureServerError(error, { service: "crm", tags: { job: "crm_tick", step: "crm" } });
      errors.push(`crm: ${error instanceof Error ? error.message.slice(0, 200) : "failed"}`);
    }
  } else trackServer("crm.tick_skipped", { reason: "flag_off" }, CRM_JOB);

  try {
    const queue = await withServerSpan("crm.wa_order_queue", () => runWaOrderQueue(db, { env: process.env, interpreter: getOrderInterpreter(process.env), sender: configuredSender() }));
    await pruneWaOrderMessages(db, new Date());
    for (const message of queue.errors.slice(0, 20)) errors.push(`wa_order: ${message}`);
  } catch (error) {
    captureServerError(error, { service: "crm", tags: { job: "crm_tick", step: "wa_order" } });
    errors.push(`wa_order: ${error instanceof Error ? error.message.slice(0, 200) : "failed"}`);
  }

  try {
    await withServerSpan("crm.menu_book_refresh", () => refreshDueMenuBooks(db, getObjectStorage(), new Date()));
  } catch (error) {
    captureServerError(error, { service: "crm", tags: { job: "crm_tick", step: "menu_book" } });
    errors.push(`menu_book: ${error instanceof Error ? error.message.slice(0, 200) : "failed"}`);
  }

  if (!report) return Response.json(crmOn ? { errors } : { skipped: "crm-background-jobs is off", errors }, { status: errors.length ? 500 : 200 });
  report.errors.push(...errors);
  trackServer("crm.tick_completed", {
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
    nightly_merchants: report.nightlyMerchants,
    owner_summaries_built: report.ownerSummary.built,
    owner_summaries_sent: report.ownerSummary.sent,
    failed_steps: report.errors.length,
    duration_ms: Date.now() - startedAt,
  }, CRM_JOB);
  return Response.json(report, { status: report.errors.length ? 500 : 200 });
}
