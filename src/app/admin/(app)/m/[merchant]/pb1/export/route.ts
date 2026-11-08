import type { NextRequest } from "next/server";
import { csvResponse } from "@/server/reports/csv";
import { pb1CsvLines } from "@/server/reports/export";
import { parseReportFilter } from "@/server/reports/filters";
import { pb1Report } from "@/server/reports/pb1";
import { todayFor } from "@/server/reports/scope";
import { requireReportAccess } from "../../_reports/access";

/** The PB1 report as CSV, with the filters the report page shows. */
export async function GET(request: NextRequest, { params }: { params: Promise<{ merchant: string }> }) {
  const { merchant: slug } = await params;
  const { db, scope, stores } = await requireReportAccess(slug);
  const query = request.nextUrl.searchParams;
  const filter = parseReportFilter(query, todayFor(stores, query.get("store")));
  const report = await pb1Report(db, scope, filter);
  const storeName = stores.find((s) => s.id === filter.storeId)?.name ?? (scope.storeIds ? "Semua toko yang Anda kelola" : "Semua toko");
  return csvResponse(`laporan-pb1-${slug}-${filter.from}-${filter.to}.csv`, pb1CsvLines(report, filter, storeName));
}
