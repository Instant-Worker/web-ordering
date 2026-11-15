import "server-only";
import type { Kysely } from "kysely";
import { getDb } from "@/server/db/client";
import type { DB } from "@/server/db/types";
import { chargeBaseLabel } from "@/lib/reports/labels";
import { type ReportFilter } from "@/server/reports/filters";
import { pb1Report } from "@/server/reports/pb1";
import { listReportStores, todayFor, type ReportScope } from "@/server/reports/scope";
import { reportTable, reportTableSchema, type ReportTable } from "../report-table";
import { defineAgentTool } from "../tool";
import { agentFilter, rangeInput } from "./range";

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
  inputSchema: rangeInput,
  outputSchema: reportTableSchema,
  run: async (input, context) => {
    const db = getDb();
    const scope: ReportScope = { merchantId: context.merchantId, storeIds: context.storeIds };
    const stores = await listReportStores(db, scope);
    return buildPb1Table(db, scope, context.merchantSlug, agentFilter(input, todayFor(stores, null)));
  },
});
