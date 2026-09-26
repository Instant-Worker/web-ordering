import type { NextRequest } from "next/server";
import { runCrmTick } from "@/server/crm-bridge";
import { cronAuthorized } from "@/server/crm-bridge/cron";
import { getDb } from "@/server/db/client";

// Runs CRM background work (ADR-019): the order relay, point holds and expiry, campaigns,
// automations, message delivery and the nightly scores. A scheduler calls it every minute with
// `Authorization: Bearer $CRM_CRON_SECRET`; overlapping calls are safe.
export const dynamic = "force-dynamic";

export async function POST(request: NextRequest) {
  if (!cronAuthorized(request.headers.get("authorization"), process.env.CRM_CRON_SECRET)) {
    return new Response(null, { status: 404 });
  }
  const report = await runCrmTick(getDb());
  // A failed step answers 500 so the scheduler's alerting sees it; the other steps still ran.
  return Response.json(report, { status: report.errors.length ? 500 : 200 });
}
