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

/** Payments per method (cash, QRIS, EDC, ...) from the same `salesReport` as Studio's Laporan page, so the two agree. */
export async function buildPaymentsTable(db: Kysely<DB>, scope: ReportScope, slug: string, filter: ReportFilter, now = new Date()): Promise<ReportTable> {
  const report = await salesReport(db, scope, filter);
  const rows = [...report.payments].sort((a, b) => b.amount - a.amount || a.name.localeCompare(b.name));
  return reportTable({
    id: `payments:${filter.from}:${filter.to}`,
    title: "Pembayaran menurut metode",
    generatedAt: now.toISOString(),
    range: { from: filter.from, to: filter.to },
    columns: [
      { key: "method", label: "Metode", type: "text" },
      { key: "count", label: "Pembayaran", type: "integer" },
      { key: "amount", label: "Dibayar", type: "rupiah" },
      { key: "refunded", label: "Dikembalikan", type: "rupiah" },
    ],
    rows: rows.map((p) => ({ method: p.name, count: p.count, amount: p.amount, refunded: p.refunded })),
    totals: {
      method: "Semua metode",
      count: rows.reduce((a, p) => a + p.count, 0),
      amount: rows.reduce((a, p) => a + p.amount, 0),
      refunded: rows.reduce((a, p) => a + p.refunded, 0),
    },
    sourceHref: `/admin/m/${slug}/sales?from=${filter.from}&to=${filter.to}`,
  });
}

export const paymentsTool = defineAgentTool({
  id: "reports_payments",
  description: "Jumlah dan nilai pembayaran menurut metode (tunai, QRIS, kartu, dan lainnya), beserta yang dikembalikan, untuk toko yang boleh dilihat pengguna, dalam rentang tanggal.",
  inputSchema: salesInput,
  outputSchema: reportTableSchema,
  run: async (input, context) => {
    const db = getDb();
    const scope: ReportScope = { merchantId: context.merchantId, storeIds: context.storeIds };
    const stores = await listReportStores(db, scope);
    const query = new URLSearchParams();
    if (input.from) query.set("from", input.from);
    if (input.to) query.set("to", input.to);
    return buildPaymentsTable(db, scope, context.merchantSlug, parseReportFilter(query, todayFor(stores, null)));
  },
});
