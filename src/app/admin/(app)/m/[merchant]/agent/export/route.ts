import type { NextRequest } from "next/server";
import { agentEnabled } from "@/server/agent/access";
import { tableCsvLines } from "@/server/agent/csv";
import { buildDailyTable } from "@/server/agent/tools/daily";
import { buildPb1Table } from "@/server/agent/tools/pb1";
import { buildProfitLossTable } from "@/server/agent/tools/profit-loss";
import { buildSalesTable } from "@/server/agent/tools/sales";
import { consumeRate } from "@/server/limits";
import { csvResponse } from "@/server/reports/csv";
import { isDate, parseReportFilter } from "@/server/reports/filters";
import { todayFor } from "@/server/reports/scope";
import { requireReportAccess } from "../../_reports/access";

/**
 * A table the agent showed, downloaded as CSV (AGT-00). It is built again here from the same functions the
 * tools use and under the session's own access, so the file holds exactly what the person may see and never
 * what a client sends.
 */
export const dynamic = "force-dynamic";

export async function GET(request: NextRequest, { params }: { params: Promise<{ merchant: string }> }) {
  const { merchant: slug } = await params;
  // The switch first: a merchant without the agent costs no query.
  if (!(await agentEnabled(slug))) return new Response(null, { status: 404 });
  const { db, scope, stores, access } = await requireReportAccess(slug);
  if (!(await consumeRate(db, "agent_export", access.merchantId))) return Response.json({ error: "Terlalu banyak unduhan. Coba lagi nanti." }, { status: 429 });
  const query = request.nextUrl.searchParams;
  const table = query.get("table");
  if (table === "sales") {
    const filter = parseReportFilter(query, todayFor(stores, null));
    return csvResponse(`penjualan-per-hari-${slug}-${filter.from}-${filter.to}.csv`, tableCsvLines(await buildSalesTable(db, scope, slug, filter)));
  }
  if (table === "pb1") {
    const filter = parseReportFilter(query, todayFor(stores, null));
    return csvResponse(`rekap-pb1-${slug}-${filter.from}-${filter.to}.csv`, tableCsvLines(await buildPb1Table(db, scope, slug, filter)));
  }
  if (table === "pnl") {
    const filter = parseReportFilter(query, todayFor(stores, null));
    return csvResponse(`laba-rugi-${slug}-${filter.from}-${filter.to}.csv`, tableCsvLines(await buildProfitLossTable(db, scope, slug, filter)));
  }
  if (table === "daily") {
    if (scope.storeIds !== null) return new Response("Ringkasan hari hanya untuk staf yang melihat semua toko.", { status: 403 });
    const asked = query.get("date");
    const date = isDate(asked) ? asked : todayFor(stores, null);
    return csvResponse(`ringkasan-hari-${slug}-${date}.csv`, tableCsvLines(await buildDailyTable(db, access.merchantId, slug, date)));
  }
  return new Response("Tabel tidak dikenal.", { status: 400 });
}
