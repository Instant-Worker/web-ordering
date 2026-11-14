import "server-only";
import type { Kysely } from "kysely";
import { z } from "zod";
import { getDb } from "@/server/db/client";
import type { DB } from "@/server/db/types";
import { parseReportFilter } from "@/server/reports/filters";
import { pb1Report } from "@/server/reports/pb1";
import { listReportStores, todayFor, type ReportScope } from "@/server/reports/scope";
import { reportTable, reportTableSchema, type ReportTable } from "../report-table";
import { defineAgentTool } from "../tool";

export const PROJECTION_METHOD =
  "Rata-rata PB1 per hari dari hari yang sudah selesai bulan ini, dikalikan jumlah hari bulan ini. Mengandaikan hari-hari berikutnya mirip, tanpa musim, libur, atau perubahan tarif. Bukan angka resmi dan bukan nasihat pajak.";

const daysInMonth = (year: number, month: number) => new Date(Date.UTC(year, month, 0)).getUTCDate();

/**
 * A straight-line estimate of this month's PB1 from the finished days so far (integer arithmetic, rounded down). On the
 * first day of the month there is no finished day, so the table has no rows and the model says so.
 */
export async function buildPb1Projection(db: Kysely<DB>, scope: ReportScope, slug: string, today: string, now = new Date()): Promise<ReportTable> {
  const [year, month, day] = today.split("-").map(Number);
  const first = `${today.slice(0, 8)}01`;
  // The figures stop at the last finished day, and so does the range the card shows.
  const doneTo = day === 1 ? today : new Date(Date.UTC(year, month - 1, day - 1)).toISOString().slice(0, 10);
  const base = { id: `pb1proj:${first}:${doneTo}`, title: "Proyeksi PB1 bulan ini (estimasi)", generatedAt: now.toISOString(), range: { from: first, to: doneTo }, estimate: { method: PROJECTION_METHOD }, sourceHref: `/admin/m/${slug}/pb1?from=${first}&to=${doneTo}` };
  const columns = [
    { key: "label", label: "Keterangan", type: "text" as const },
    { key: "days", label: "Hari", type: "integer" as const },
    { key: "tax", label: "PB1", type: "rupiah" as const },
  ];
  if (day === 1) return reportTable({ ...base, columns, rows: [] });
  const report = await pb1Report(db, scope, parseReportFilter(new URLSearchParams({ from: first, to: doneTo }), today));
  const done = day - 1;
  const total = daysInMonth(year, month);
  return reportTable({
    ...base,
    columns,
    rows: [
      { label: "Tercatat sampai kemarin", days: done, tax: report.taxAmount },
      { label: "Rata-rata per hari", days: 1, tax: Math.floor(report.taxAmount / done) },
      { label: "Proyeksi satu bulan (estimasi)", days: total, tax: Math.floor((report.taxAmount * total) / done) },
    ],
  });
}

export const pb1ProjectionTool = defineAgentTool({
  id: "tax_pb1_projection",
  description: "Proyeksi PB1 bulan ini sebagai estimasi, dari rata-rata hari yang sudah selesai. Selalu sebut hasilnya estimasi.",
  inputSchema: z.object({}),
  outputSchema: reportTableSchema,
  run: async (_input, context) => {
    const db = getDb();
    const scope: ReportScope = { merchantId: context.merchantId, storeIds: context.storeIds };
    const stores = await listReportStores(db, scope);
    return buildPb1Projection(db, scope, context.merchantSlug, todayFor(stores, null));
  },
});
