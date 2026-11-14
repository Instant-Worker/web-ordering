import "server-only";
import { sql, type Kysely } from "kysely";
import { getDb } from "@/server/db/client";
import type { DB } from "@/server/db/types";
import { orderStatusLabel } from "@/lib/reports/labels";
import { ORDER_STATUSES, parseReportFilter, type ReportFilter } from "@/server/reports/filters";
import { listReportStores, ordersWhere, todayFor, type ReportScope } from "@/server/reports/scope";
import { reportTable, reportTableSchema, type ReportTable } from "../report-table";
import { defineAgentTool } from "../tool";
import { salesInput } from "./sales";

/** How many orders sit in each status in the range, from the same orders Studio's order list shows. Test orders are left out. */
export async function buildOpsOrdersTable(db: Kysely<DB>, scope: ReportScope, slug: string, filter: ReportFilter, now = new Date()): Promise<ReportTable> {
  const { rows } = await sql<{ status: string; orders: string }>`
    SELECT o.status, count(*)::text AS orders FROM orders o WHERE ${ordersWhere(scope, filter)} GROUP BY o.status`.execute(db);
  const counts = new Map(rows.map((r) => [r.status, Number(r.orders)]));
  const known: readonly string[] = ORDER_STATUSES;
  // Every status shows once there is any order, so "0 waiting" can be read from the table; no orders at all is an empty table.
  const ordered = !counts.size ? [] : [...ORDER_STATUSES, ...[...counts.keys()].filter((s) => !known.includes(s)).sort()];
  return reportTable({
    id: `ops-orders:${filter.from}:${filter.to}`,
    title: "Pesanan menurut status",
    generatedAt: now.toISOString(),
    range: { from: filter.from, to: filter.to },
    columns: [
      { key: "status", label: "Status", type: "text" },
      { key: "orders", label: "Pesanan", type: "integer" },
    ],
    rows: ordered.map((s) => ({ status: orderStatusLabel(s), orders: counts.get(s) ?? 0 })),
    totals: { status: "Semua pesanan", orders: [...counts.values()].reduce((a, b) => a + b, 0) },
    sourceHref: `/admin/m/${slug}/orders?from=${filter.from}&to=${filter.to}`,
  });
}

export const opsOrdersTool = defineAgentTool({
  id: "reports_orders_status",
  description: "Jumlah pesanan menurut status (menunggu bayar, diproses, siap, selesai, dibatalkan, dan seterusnya) untuk toko yang boleh dilihat pengguna, dalam rentang tanggal.",
  inputSchema: salesInput,
  outputSchema: reportTableSchema,
  run: async (input, context) => {
    const db = getDb();
    const scope: ReportScope = { merchantId: context.merchantId, storeIds: context.storeIds };
    const stores = await listReportStores(db, scope);
    const query = new URLSearchParams();
    if (input.from) query.set("from", input.from);
    if (input.to) query.set("to", input.to);
    return buildOpsOrdersTable(db, scope, context.merchantSlug, parseReportFilter(query, todayFor(stores, null)));
  },
});
