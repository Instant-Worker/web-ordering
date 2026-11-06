import type { NextRequest } from "next/server";
import { releaseScheduledKitchenTickets } from "@/server/counter/printing";
import { cronAuthorized } from "@/server/crm-bridge/cron";
import { getDb } from "@/server/db/client";
import { captureServerMessage, systemActor, trackServer } from "@/server/telemetry/posthog";

const POS_JOB = systemActor("pos");

// The per-minute tick (ADR-036, ADR-043). Its only job now is to release the kitchen tickets of
// scheduled orders; the ESB push work it used to run is gone (ADR-102). A scheduler calls it every
// minute with `Authorization: Bearer $POS_CRON_SECRET`; overlapping calls are safe.
export const dynamic = "force-dynamic";

export async function POST(request: NextRequest) {
  if (!cronAuthorized(request.headers.get("authorization"), process.env.POS_CRON_SECRET)) {
    return new Response(null, { status: 404 });
  }
  const { released, errors } = await releaseScheduledKitchenTickets(getDb());
  const report = { kitchen: { released: released.length }, errors: errors.map((e) => ({ orderId: e.orderId, message: e.message })) };
  trackServer("pos.tick_completed", { kitchen_released: report.kitchen.released, errors: report.errors.length }, POS_JOB);
  if (report.errors.length) {
    captureServerMessage("Tick reported errors", { service: "pos", extra: { errors: report.errors } });
  }
  // A failed release answers 500 so the scheduler's alerting sees it; the order is retried next tick.
  return Response.json(report, { status: report.errors.length ? 500 : 200 });
}
