import type { NextRequest } from "next/server";
import { cronAuthorized } from "@/server/crm-bridge/cron";
import { getDb } from "@/server/db/client";
import { runPosTick } from "@/server/pos/runner";
import { captureServerMessage, isFlagEnabled, systemActor, trackServer } from "@/server/telemetry/posthog";

const POS_JOB = systemActor("pos");

// Runs POS background work (ADR-036): due order pushes and menu pushes, each with its integration's
// adapter. A scheduler calls it every minute with `Authorization: Bearer $POS_CRON_SECRET`;
// overlapping calls are safe.
export const dynamic = "force-dynamic";

export async function POST(request: NextRequest) {
  if (!cronAuthorized(request.headers.get("authorization"), process.env.POS_CRON_SECRET)) {
    return new Response(null, { status: 404 });
  }
  // PostHog's `pos-background-jobs` flag pauses the tick without a redeploy (docs/TELEMETRY.md).
  if (!(await isFlagEnabled("pos-background-jobs", POS_JOB))) {
    trackServer("pos.tick_skipped", { reason: "flag_off" }, POS_JOB);
    return Response.json({ skipped: "pos-background-jobs is off" });
  }
  const report = await runPosTick(getDb());
  trackServer(
    "pos.tick_completed",
    {
      orders_succeeded: report.orders.succeeded,
      orders_retry: report.orders.retry,
      orders_dead: report.orders.dead,
      menus_succeeded: report.menus.succeeded,
      menus_retry: report.menus.retry,
      menus_dead: report.menus.dead,
      held: report.held.length,
      errors: report.errors.length,
    },
    POS_JOB,
  );
  if (report.errors.length) {
    captureServerMessage("POS tick reported errors", { service: "pos", extra: { errors: report.errors } });
  }
  // Ignored config keys hold nothing, so the tick still answers 200; they are logged once per pass.
  if (report.warnings.length) {
    captureServerMessage("POS tick ignored config keys", { service: "pos", level: "warning", extra: { warnings: report.warnings } });
  }
  // A wrongly set up integration, or a database error, answers 500 so the scheduler's alerting sees it.
  return Response.json(report, { status: report.errors.length ? 500 : 200 });
}
