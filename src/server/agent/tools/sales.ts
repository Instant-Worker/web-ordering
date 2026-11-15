import "server-only";
import type { Kysely } from "kysely";
import type { DB } from "@/server/db/types";
import { getDb } from "@/server/db/client";
import { type ReportFilter } from "@/server/reports/filters";
import { salesReport } from "@/server/reports/sales";
import { listReportStores, todayFor, type ReportScope } from "@/server/reports/scope";
import { reportTable, reportTableSchema, type ReportTable } from "../report-table";
import { defineAgentTool } from "../tool";
import { agentFilter, rangeInput } from "./range";

/** Sales per day, from the same `salesReport` as Studio's Laporan page, so the two always agree. */
export async function buildSalesTable(db: Kysely<DB>, scope: ReportScope, slug: string, filter: ReportFilter, now = new Date()): Promise<ReportTable> {
  const report = await salesReport(db, scope, filter);
  return reportTable({
    id: `sales:${filter.from}:${filter.to}`,
    title: "Penjualan per hari",
    generatedAt: now.toISOString(),
    range: { from: filter.from, to: filter.to },
    columns: [
      { key: "date", label: "Tanggal", type: "date" },
      { key: "orders", label: "Pesanan", type: "integer" },
      { key: "net", label: "Penjualan bersih", type: "rupiah" },
    ],
    rows: [...report.daily].sort((a, b) => a.date.localeCompare(b.date)).map((d) => ({ date: d.date, orders: d.orders, net: d.net })),
    totals: { date: "Total", orders: report.summary.orders, net: report.summary.net },
    sourceHref: `/admin/m/${slug}/sales?from=${filter.from}&to=${filter.to}`,
  });
}

export const salesInput = rangeInput;

export const salesTool = defineAgentTool({
  id: "reports_sales",
  description: "Penjualan bersih dan jumlah pesanan per hari untuk toko yang boleh dilihat pengguna, dalam rentang tanggal.",
  inputSchema: salesInput,
  outputSchema: reportTableSchema,
  run: async (input, context) => {
    const db = getDb();
    const scope: ReportScope = { merchantId: context.merchantId, storeIds: context.storeIds };
    const stores = await listReportStores(db, scope);
    return buildSalesTable(db, scope, context.merchantSlug, agentFilter(input, todayFor(stores, null)));
  },
});
