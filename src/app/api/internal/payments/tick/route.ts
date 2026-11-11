import type { NextRequest } from "next/server";
import { sweepCounterQris } from "@/server/counter/qris";
import { cronAuthorized } from "@/server/crm-bridge/cron";
import { getDb } from "@/server/db/client";
import { sweepExpiredTestOrders } from "@/server/order/test-orders";
import { sweepExpiredPayments } from "@/server/payments/online";
import { captureServerMessage, isFlagEnabled, systemActor, trackServer, withServerSpan } from "@/server/telemetry/posthog";

const PAYMENTS_JOB = systemActor("payments");
export const dynamic = "force-dynamic";

export async function POST(request: NextRequest) {
  if (!cronAuthorized(request.headers.get("authorization"), process.env.PAYMENTS_CRON_SECRET)) return new Response(null, { status: 404 });
  if (!(await isFlagEnabled("payments-background-jobs", PAYMENTS_JOB))) {
    trackServer("order.payment_tick_skipped", { reason: "flag_off" }, PAYMENTS_JOB);
    return Response.json({ skipped: "payments-background-jobs is off" });
  }
  const db = getDb();
  const startedAt = Date.now();
  const report = await withServerSpan("order.payment_expiry_sweep", () => sweepExpiredPayments(db));
  const counterQris = await withServerSpan("counter.qris_expiry_sweep", () => sweepCounterQris(db));
  const testOrders = await withServerSpan("order.test_order_expiry_sweep", () => sweepExpiredTestOrders(db));
  trackServer("order.payment_tick_completed", {
    ...report,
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
  return Response.json({ ...report, counterQris, testOrdersDeleted: testOrders.deleted }, { status: report.failed || counterQris.failed ? 500 : 200 });
}
