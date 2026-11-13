import "server-only";
import type { Kysely } from "kysely";
import { z } from "zod";
import { getDb } from "@/server/db/client";
import type { DB } from "@/server/db/types";
import { isDate } from "@/server/reports/filters";
import { listReportStores, todayFor, type ReportScope } from "@/server/reports/scope";
import { loadSummaryFacts, studioBaseUrl } from "@/server/owner-summary/facts";
import { reportTable, reportTableSchema, type ReportTable } from "../report-table";
import { defineAgentTool } from "../tool";

/** The day's sales per store with the same day last week, from the figures behind the owner's daily summary. */
export async function buildDailyTable(db: Kysely<DB>, merchantId: string, slug: string, date: string, now = new Date()): Promise<ReportTable> {
  const facts = await loadSummaryFacts(db, merchantId, date, studioBaseUrl(), now);
  return reportTable({
    id: `daily:${date}`,
    title: "Ringkasan hari",
    generatedAt: now.toISOString(),
    range: { from: date, to: date },
    columns: [
      { key: "store", label: "Toko", type: "text" },
      { key: "state", label: "Keadaan", type: "text" },
      { key: "orders", label: "Pesanan", type: "integer" },
      { key: "net", label: "Penjualan bersih", type: "rupiah" },
      { key: "lastWeekNet", label: "Hari yang sama minggu lalu", type: "rupiah" },
    ],
    rows: facts.stores.map((s) => ({ store: s.name, state: s.closed ? "Tutup sementara" : "Buka", orders: s.orders, net: s.net, lastWeekNet: s.lastWeekNet })),
    totals: { store: "Semua toko", state: null, orders: facts.totals.orders, net: facts.totals.net, lastWeekNet: facts.totals.lastWeekNet },
    sourceHref: `/admin/m/${slug}/sales?from=${date}&to=${date}`,
  });
}

export const dailyTool = defineAgentTool({
  id: "facts_daily",
  description: "Ringkasan satu hari untuk semua toko: pesanan dan penjualan bersih per toko, dibanding hari yang sama minggu lalu.",
  inputSchema: z.object({ date: z.string().optional().describe("Tanggal usaha, YYYY-MM-DD. Kosong berarti hari ini.") }),
  outputSchema: reportTableSchema,
  run: async (input, context) => {
    // The summary reads every store, as the one sent to the owner does; a manager of one store must not see the others.
    if (context.storeIds !== null) throw new Error("Ringkasan hari hanya untuk staf yang melihat semua toko.");
    const db = getDb();
    const scope: ReportScope = { merchantId: context.merchantId, storeIds: null };
    const date = input.date && isDate(input.date) ? input.date : todayFor(await listReportStores(db, scope), null);
    return buildDailyTable(db, context.merchantId, context.merchantSlug, date);
  },
});
