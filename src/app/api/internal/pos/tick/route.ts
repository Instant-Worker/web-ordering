import type { NextRequest } from "next/server";
import { releaseScheduledKitchenTickets } from "@/server/counter/printing";
import { cronAuthorized } from "@/server/crm-bridge/cron";
import { getDb } from "@/server/db/client";
import { captureServerMessage, systemActor, trackServer, withServerSpan } from "@/server/telemetry/posthog";

const POS_JOB = systemActor("pos");
export const dynamic = "force-dynamic";

export async function POST(request: NextRequest) {
  if (!cronAuthorized(request.headers.get("authorization"), process.env.POS_CRON_SECRET)) return new Response(null, { status: 404 });
  const startedAt = Date.now();
  const { released, errors } = await withServerSpan("pos.scheduled_kitchen_release", () => releaseScheduledKitchenTickets(getDb()));
  const report = { kitchen: { released: released.length }, errors: errors.map((error) => ({ orderId: error.orderId, message: error.message })) };
  trackServer("pos.tick_completed", { kitchen_released: report.kitchen.released, errors: report.errors.length, duration_ms: Date.now() - startedAt }, POS_JOB);
  if (report.errors.length) captureServerMessage("Tick reported errors", { service: "pos", extra: { errors: report.errors } });
  return Response.json(report, { status: report.errors.length ? 500 : 200 });
}
