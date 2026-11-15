import "server-only";
import type { Kysely } from "kysely";
import { COST_CATEGORIES, COST_CATEGORY_LABELS } from "@/lib/pnl/proration";
import { getDb } from "@/server/db/client";
import { profitAndLoss, type PnlColumn } from "@/server/pnl/report";
import type { DB } from "@/server/db/types";
import type { ReportFilter } from "@/server/reports/filters";
import { listReportStores, todayFor, type ReportScope } from "@/server/reports/scope";
import { reportTable, reportTableSchema, type ReportTable } from "../report-table";
import { defineAgentTool } from "../tool";
import { agentFilter, rangeInput } from "./range";

/**
 * The same profit and loss as Studio's Laba rugi page (`profitAndLoss`), all stores in one column. Food cost
 * comes only from dishes that have a recipe, so when none do, food cost and the profits that depend on it are
 * left empty instead of shown as a full margin; the coverage row says how much of the sales had a recipe.
 */
export async function buildProfitLossTable(db: Kysely<DB>, scope: ReportScope, slug: string, filter: ReportFilter, now = new Date()): Promise<ReportTable> {
  const report = await profitAndLoss(db, scope, filter);
  const column: PnlColumn | undefined = report.all ?? report.stores[0];
  const noRecipe = !column || (column.costedSales === 0 && column.itemSales > 0);
  const rows: { key: string; label: string; amount: number | null; share: number | null }[] = [];
  const add = (key: string, label: string, amount: number | null, share: number | null = null) => rows.push({ key, label, amount, share });
  if (column) {
    add("gross", "Penjualan kotor", column.gross);
    add("discounts", "Diskon", -column.discounts);
    add("refunds", "Batal dan refund", -column.refunds);
    add("net", "Penjualan bersih", column.net);
    add("foodCost", "Food cost (dari menu yang punya resep)", noRecipe ? null : -column.foodCost);
    add("grossProfit", "Laba kotor", noRecipe ? null : column.grossProfit);
    for (const category of COST_CATEGORIES) if (column.costs[category] > 0) add(`cost_${category}`, COST_CATEGORY_LABELS[category], -column.costs[category]);
    add("opex", "Biaya operasional", -column.opex);
    add("operatingProfit", "Laba operasional", noRecipe ? null : column.operatingProfit);
    add("coverage", "Cakupan resep (bagian penjualan yang punya resep)", null, column.coverageBp === null ? null : Math.round(column.coverageBp / 100));
  }
  return reportTable({
    id: `pnl:${filter.from}:${filter.to}`,
    title: noRecipe && column ? "Laba rugi (belum ada resep, food cost dan laba belum dihitung)" : "Laba rugi",
    generatedAt: now.toISOString(),
    range: { from: filter.from, to: filter.to },
    columns: [
      { key: "key", label: "Kode", type: "text" },
      { key: "label", label: "Komponen", type: "text" },
      { key: "amount", label: "Jumlah", type: "rupiah" },
      { key: "share", label: "Cakupan", type: "percent" },
    ],
    rows,
    sourceHref: `/admin/m/${slug}/profit?from=${filter.from}&to=${filter.to}`,
  });
}

export const profitLossTool = defineAgentTool({
  id: "reports_profit_loss",
  description: "Laba rugi seperti halaman Laba rugi di Studio: penjualan bersih, food cost (hanya dari menu yang punya resep), laba kotor, biaya operasional per kategori, dan laba operasional, dalam rentang tanggal.",
  inputSchema: rangeInput,
  outputSchema: reportTableSchema,
  run: async (input, context) => {
    const db = getDb();
    const scope: ReportScope = { merchantId: context.merchantId, storeIds: context.storeIds };
    const stores = await listReportStores(db, scope);
    return buildProfitLossTable(db, scope, context.merchantSlug, agentFilter(input, todayFor(stores, null)));
  },
});
