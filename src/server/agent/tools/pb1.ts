import "server-only";
import type { Kysely } from "kysely";
import { z } from "zod";
import { getDb } from "@/server/db/client";
import type { DB } from "@/server/db/types";
import { chargeBaseLabel } from "@/lib/reports/labels";
import { parseReportFilter, type ReportFilter } from "@/server/reports/filters";
import { pb1Report } from "@/server/reports/pb1";
import { listReportStores, todayFor, type ReportScope } from "@/server/reports/scope";
import { reportTable, reportTableSchema, type ReportTable } from "../report-table";
import { defineAgentTool } from "../tool";

/** The PB1 recap of Studio's Laporan PB1: the tax each sold order stored, per store and rule. Nothing is recomputed. */
export async function buildPb1Table(db: Kysely<DB>, scope: ReportScope, slug: string, filter: ReportFilter, now = new Date()): Promise<ReportTable> {
  const report = await pb1Report(db, scope, filter);
  return reportTable({
    id: `pb1:${filter.from}:${filter.to}`,
    title: "Rekap PB1",
    generatedAt: now.toISOString(),
    range: { from: filter.from, to: filter.to },
    columns: [
      { key: "store", label: "Cabang", type: "text" },
      { key: "rule", label: "Aturan", type: "text" },
      { key: "basis", label: "Dasar hitung", type: "text" },
      { key: "orders", label: "Pesanan", type: "integer" },
      { key: "base", label: "Dasar pajak", type: "rupiah" },
      { key: "tax", label: "PB1 tercatat", type: "rupiah" },
    ],
    rows: report.lines.map((l) => ({
      store: l.storeName,
      rule: l.rate === null ? l.name : `${l.name} (${l.rate}%)`,
      basis: chargeBaseLabel(l.base),
      orders: l.orders,
      base: l.baseAmount,
      tax: l.taxAmount,
    })),
    totals: { store: "Semua cabang", rule: null, basis: null, orders: report.taxedOrders, base: report.baseAmount, tax: report.taxAmount },
    sourceHref: `/admin/m/${slug}/pb1?from=${filter.from}&to=${filter.to}`,
  });
}

export const pb1Tool = defineAgentTool({
  id: "tax_pb1_recap",
  description: "Rekap PB1 yang tersimpan di pesanan dibayar, per cabang dan aturan, dalam rentang tanggal. Hanya rekap pesanan, bukan angka resmi.",
  inputSchema: z.object({
    from: z.string().optional().describe("Tanggal awal, YYYY-MM-DD. Kosong berarti 7 hari terakhir."),
    to: z.string().optional().describe("Tanggal akhir, YYYY-MM-DD. Kosong berarti hari ini."),
  }),
  outputSchema: reportTableSchema,
  run: async (input, context) => {
    const db = getDb();
    const scope: ReportScope = { merchantId: context.merchantId, storeIds: context.storeIds };
    const stores = await listReportStores(db, scope);
    const query = new URLSearchParams();
    if (input.from) query.set("from", input.from);
    if (input.to) query.set("to", input.to);
    return buildPb1Table(db, scope, context.merchantSlug, parseReportFilter(query, todayFor(stores, null)));
  },
});
