import type { NextRequest } from "next/server";
import { csvResponse } from "@/server/reports/csv";
import { orderCsvLines } from "@/server/reports/export";
import { parseOrderFilter } from "@/server/reports/filters";
import { exportStudioOrders } from "@/server/reports/orders";
import { todayFor } from "@/server/reports/scope";
import { requireReportAccess } from "../../_reports/access";

/** The order list as CSV, with the filters the list shows. */
export async function GET(request: NextRequest, { params }: { params: Promise<{ merchant: string }> }) {
  const { merchant: slug } = await params;
  const { db, scope, stores } = await requireReportAccess(slug);
  const query = request.nextUrl.searchParams;
  const filter = parseOrderFilter(query, todayFor(stores, query.get("store")));
  return csvResponse(`pesanan-${slug}-${filter.from}-${filter.to}.csv`, orderCsvLines(exportStudioOrders(db, scope, filter)));
}
