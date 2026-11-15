import "server-only";
import type { Kysely } from "kysely";
import { getDb } from "@/server/db/client";
import type { DB } from "@/server/db/types";
import { parseReportFilter, type ReportFilter } from "@/server/reports/filters";
import { salesReport } from "@/server/reports/sales";
import { listReportStores, todayFor, type ReportScope } from "@/server/reports/scope";
import { reportTable, reportTableSchema, type ReportTable } from "../report-table";
import { defineAgentTool } from "../tool";
import { salesInput } from "./sales";

/**
 * How the sales figure is built: menu value, discounts, charges and rounding down to net sales, then what was paid
 * and refunded. From the same `salesReport` as Studio's Laporan page. It holds no ingredient cost (HPP), so the title
 * says so and nothing here is a profit (AGT-02, ADR-120).
 */
export async function buildFinanceSummary(db: Kysely<DB>, scope: ReportScope, slug: string, filter: ReportFilter, now = new Date()): Promise<ReportTable> {
  const { summary } = await salesReport(db, scope, filter);
  const rows = [
    { key: "gross", label: "Nilai menu (sebelum diskon)", amount: summary.gross },
    { key: "discounts", label: "Diskon", amount: -summary.discounts },
    { key: "charges", label: "Biaya dan pajak di struk", amount: summary.charges },
    { key: "rounding", label: "Pembulatan", amount: summary.rounding },
    { key: "net", label: "Penjualan bersih", amount: summary.net },
    { key: "refunds", label: "Dikembalikan ke pelanggan", amount: -summary.refunds },
    { key: "paid", label: "Dibayar pelanggan", amount: summary.paid },
  ];
  return reportTable({
    id: `finance:${filter.from}:${filter.to}`,
    title: "Ringkasan penjualan (belum termasuk biaya bahan atau HPP)",
    generatedAt: now.toISOString(),
    range: { from: filter.from, to: filter.to },
    columns: [
      { key: "key", label: "Kode", type: "text" },
      { key: "label", label: "Komponen", type: "text" },
      { key: "amount", label: "Jumlah", type: "rupiah" },
    ],
    rows,
    sourceHref: `/admin/m/${slug}/sales?from=${filter.from}&to=${filter.to}`,
  });
}

export const financeSummaryTool = defineAgentTool({
  id: "reports_finance_summary",
  description: "Rincian penjualan bersih (nilai menu, diskon, biaya dan pajak di struk, pembulatan), yang dibayar dan yang dikembalikan, dalam rentang tanggal. Belum termasuk biaya bahan (HPP), jadi bukan laba.",
  inputSchema: salesInput,
  outputSchema: reportTableSchema,
  run: async (input, context) => {
    const db = getDb();
    const scope: ReportScope = { merchantId: context.merchantId, storeIds: context.storeIds };
    const stores = await listReportStores(db, scope);
    const query = new URLSearchParams();
    if (input.from) query.set("from", input.from);
    if (input.to) query.set("to", input.to);
    return buildFinanceSummary(db, scope, context.merchantSlug, parseReportFilter(query, todayFor(stores, null)));
  },
});
