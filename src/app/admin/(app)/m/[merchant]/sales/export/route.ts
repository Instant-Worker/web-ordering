import type { NextRequest } from "next/server";
import { csvResponse } from "@/server/reports/csv";
import { salesCsvLines } from "@/server/reports/export";
import { parseReportFilter } from "@/server/reports/filters";
import { salesReport } from "@/server/reports/sales";
import { todayFor } from "@/server/reports/scope";
import { requireReportAccess } from "../../_reports/access";

/** The sales report as CSV, with the filters the report page shows. */
export async function GET(request: NextRequest, { params }: { params: Promise<{ merchant: string }> }) {
  const { merchant: slug } = await params;
  const { db, scope, stores } = await requireReportAccess(slug);
  const query = request.nextUrl.searchParams;
  const filter = parseReportFilter(query, todayFor(stores, query.get("store")));
  const report = await salesReport(db, scope, filter);
  const storeName = stores.find((s) => s.id === filter.storeId)?.name ?? (scope.storeIds ? "Semua toko yang Anda kelola" : "Semua toko");
  return csvResponse(`laporan-penjualan-${slug}-${filter.from}-${filter.to}.csv`, salesCsvLines(report, filter, storeName));
}
