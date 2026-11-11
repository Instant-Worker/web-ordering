import type { NextRequest } from "next/server";
import { sweepCounterQris } from "@/server/counter/qris";
import { cronAuthorized } from "@/server/crm-bridge/cron";
import { getDb } from "@/server/db/client";
import { sweepExpiredTestOrders } from "@/server/order/test-orders";
import { sweepExpiredPayments } from "@/server/payments/online";
import { captureServerMessage, isFlagEnabled, systemActor, trackServer, withServerSpan } from "@/server/telemetry/posthog";

const PAYMENTS_JOB = systemActor("payments");

// Ends online payments past their time (ADR-034): each one is checked with its gateway once more, so a
// late payment is still accepted, and the rest become `expired` with their orders. A scheduler calls it
// every minute with `Authorization: Bearer $PAYMENTS_CRON_SECRET`; overlapping calls are safe. The same
// tick deletes test orders whose time is up.
export const dynamic = "force-dynamic";

export async function POST(request: NextRequest) {
  if (!cronAuthorized(request.headers.get("authorization"), process.env.PAYMENTS_CRON_SECRET)) return new Response(null, { status: 404 });
  // PostHog's `payments-background-jobs` flag pauses the sweep without a redeploy (docs/TELEMETRY.md).
  if (!(await isFlagEnabled("payments-background-jobs", PAYMENTS_JOB))) {
    trackServer("order.payment_tick_skipped", { reason: "flag_off" }, PAYMENTS_JOB);
    return Response.json({ skipped: "payments-background-jobs is off" });
  }
  const db = getDb();
  const startedAt = Date.now();
  const report = await withServerSpan("order.payment_expiry_sweep", () => sweepExpiredPayments(db));
  // QRIS shown at the counter (#154) end the same way.
  const counterQris = await withServerSpan("counter.qris_expiry_sweep", () => sweepCounterQris(db));
  // Test orders past their 24 hours go on the same minute tick (ADR-058).
  const testOrders = await withServerSpan("order.test_order_expiry_sweep", () => sweepExpiredTestOrders(db));
  trackServer("order.payment_tick_completed", {
    checked: report.checked,
    expired: report.expired,
    paid: report.paid,
    failed: report.failed,
    counter_qris_checked: counterQris.checked,
    counter_qris_ended: counterQris.ended,
    counter_qris_paid: counterQris.paid,
    counter_qris_failed: counterQris.failed,
    test_orders_deleted: testOrders.deleted,
    duration_ms: Date.now() - startedAt,
  }, PAYMENTS_JOB);
  if (report.failed || counterQris.failed) {
    captureServerMessage("Payment expiry tick could not check payments", {
      service: "order",
      extra: { failed: report.failed, counter_qris_failed: counterQris.failed, checked: report.checked, counter_qris_checked: counterQris.checked },
    });
  }
  // A failed check answers 500 so the scheduler's alerting sees it.
  return Response.json({ ...report, counterQris, testOrdersDeleted: testOrders.deleted }, { status: report.failed || counterQris.failed ? 500 : 200 });
}
