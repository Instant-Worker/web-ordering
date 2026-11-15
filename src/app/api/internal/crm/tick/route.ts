import type { NextRequest } from "next/server";
import { getOrderInterpreter } from "@/server/ai/order-agent";
import { runCrmTick } from "@/server/crm-bridge";
import { cronAuthorized } from "@/server/crm-bridge/cron";
import { withDeadline } from "@/server/crm-bridge/deadline";
import { configuredSender } from "@/server/crm/messaging";
import { getDb } from "@/server/db/client";
import { killSwitchOn } from "@/server/platform/settings";
import { refreshDueMenuBooks } from "@/server/order/wa/menu-book-store";
import { pruneWaOrderMessages, runWaOrderQueue } from "@/server/order/wa/queue";
import { getObjectStorage } from "@/server/storage/object-storage";
import { captureServerError, isFlagEnabled, systemActor, trackServer, withServerSpan } from "@/server/telemetry/posthog";

const CRM_JOB = systemActor("crm");

// A tick answers within a minute (the deploy check waits 60s): each step has its own limit, and the menu book,
// which draws pictures and writes to storage, runs after the answer. One menu-book pass runs at a time.
const CRM_STEP_MS = 25_000;
const WA_QUEUE_STEP_MS = 15_000;
// A pass that stalls (storage sending headers, then nothing) must not keep the flag set: after this the next tick may start another.
const MENU_BOOK_PASS_MS = 120_000;
// Per process, not a global lock: a pass is idempotent (keyed by the menu's hash), so two instances drawing at once is harmless.
let menuBooksRunning = false;

// Runs CRM background work (ADR-019): the order relay, point holds and expiry, campaigns,
// automations, message delivery and the nightly scores. A scheduler calls it every minute with
// `Authorization: Bearer $CRM_CRON_SECRET`; overlapping calls are safe.
export const dynamic = "force-dynamic";

export async function POST(request: NextRequest) {
  if (!cronAuthorized(request.headers.get("authorization"), process.env.CRM_CRON_SECRET)) return new Response(null, { status: 404 });
  const db = getDb();
  const startedAt = Date.now();
  const errors: string[] = [];
  // PostHog's `crm-background-jobs` flag pauses the CRM work without a redeploy (docs/TELEMETRY.md). It does not pause the
  // order conversation: that has its own switch per merchant (`wa_order_settings.enabled`), and a guest's answer must not wait on CRM's flag.
  const crmOn = (await killSwitchOn(db, "kill_crm_jobs")) && (await isFlagEnabled("crm-background-jobs", CRM_JOB));
  let report: Awaited<ReturnType<typeof runCrmTick>> | null = null;
  if (crmOn) {
    try {
      report = await withServerSpan("crm.background_tick", () => withDeadline("crm tick", CRM_STEP_MS, () => runCrmTick(db)));
    } catch (error) {
      captureServerError(error, { service: "crm", tags: { job: "crm_tick", step: "crm" } });
      errors.push(`crm: ${error instanceof Error ? error.message.slice(0, 200) : "failed"}`);
    }
  } else trackServer("crm.tick_skipped", { reason: "flag_off" }, CRM_JOB);

  // The order conversation (ADR-090): what the webhook left unread or unsent, and the 90-day clean-up of its text.
  try {
    const queue = await withServerSpan("crm.wa_order_queue", () =>
      withDeadline("wa order queue", WA_QUEUE_STEP_MS, async () => {
        const result = await runWaOrderQueue(db, { env: process.env, interpreter: getOrderInterpreter(process.env), sender: configuredSender() });
        await pruneWaOrderMessages(db, new Date());
        return result;
      }),
    );
    // Every failed conversation counts, so the scheduler's alerting sees the damage and not only that the step failed.
    for (const message of queue.errors.slice(0, 20)) errors.push(`wa_order: ${message}`);
  } catch (error) {
    captureServerError(error, { service: "crm", tags: { job: "crm_tick", step: "wa_order" } });
    errors.push(`wa_order: ${error instanceof Error ? error.message.slice(0, 200) : "failed"}`);
  }

  // The daily menu book of each WhatsApp store (ROB-14): from 06:00 local time, drawn only when the menu changed.
  // It runs after the answer, so slow storage or drawing cannot hold the tick; the next tick starts another pass once this one ends.
  // Its failures go to Sentry and to the menu_books row (Studio shows it), not to this tick's `errors`.
  if (!menuBooksRunning) {
    menuBooksRunning = true;
    void withServerSpan("crm.menu_book_refresh", () => withDeadline("menu book pass", MENU_BOOK_PASS_MS, () => refreshDueMenuBooks(db, getObjectStorage(), new Date())))
      .catch((error) => captureServerError(error, { service: "crm", tags: { job: "crm_tick", step: "menu_book" } }))
      .finally(() => {
        menuBooksRunning = false;
      });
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
  // A failed step answers 500 so the scheduler's alerting sees it; the other steps still ran.
  return Response.json(report, { status: report.errors.length ? 500 : 200 });
}
