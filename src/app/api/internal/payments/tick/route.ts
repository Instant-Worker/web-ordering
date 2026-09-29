import type { NextRequest } from "next/server";
import { cronAuthorized } from "@/server/crm-bridge/cron";
import { getDb } from "@/server/db/client";
import { sweepExpiredPayments } from "@/server/payments/online";

// Ends online payments past their time (ADR-034): each one is checked with its gateway once more, so a
// late payment is still accepted, and the rest become `expired` with their orders. A scheduler calls it
// every minute with `Authorization: Bearer $PAYMENTS_CRON_SECRET`; overlapping calls are safe.
export const dynamic = "force-dynamic";

export async function POST(request: NextRequest) {
  if (!cronAuthorized(request.headers.get("authorization"), process.env.PAYMENTS_CRON_SECRET)) {
    return new Response(null, { status: 404 });
  }
  const report = await sweepExpiredPayments(getDb());
  return Response.json(report, { status: report.failed ? 500 : 200 });
}
