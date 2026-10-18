import type { NextRequest } from "next/server";
import { parsePnlFilter, pnlCsvLines, profitAndLoss } from "@/server/pnl/report";
import { csvResponse } from "@/server/reports/csv";
import { todayFor } from "@/server/reports/scope";
import { requireReportAccess } from "../../_reports/access";

/** The P&L as CSV, with the period and store the page shows; the same scope checks as the page. */
export async function GET(request: NextRequest, { params }: { params: Promise<{ merchant: string }> }) {
  const { merchant: slug } = await params;
  const { db, scope, stores } = await requireReportAccess(slug);
  const query = request.nextUrl.searchParams;
  const filter = parsePnlFilter(query, todayFor(stores, query.get("store")));
  const report = await profitAndLoss(db, scope, filter);
  return csvResponse(`laba-rugi-${slug}-${filter.from}-${filter.to}.csv`, pnlCsvLines(report));
}
