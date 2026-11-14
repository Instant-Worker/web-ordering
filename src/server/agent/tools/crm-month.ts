import "server-only";
import type { Kysely } from "kysely";
import { z } from "zod";
import { getDb } from "@/server/db/client";
import type { DB } from "@/server/db/types";
import { crmDb } from "@/server/crm/db";
import { monthNumbers } from "@/server/crm/month-summary";
import { localDate } from "@/server/crm/time";
import { reportTable, reportTableSchema, type ReportTable } from "../report-table";
import { defineAgentTool } from "../tool";

const day = (d: Date) => {
  const { year, month, day: dd } = localDate(d);
  return `${year}-${String(month).padStart(2, "0")}-${String(dd).padStart(2, "0")}`;
};

/**
 * The four numbers of Studio's Ringkasan pelanggan: this month so far against the same days of last month. The
 * figures are counts of people and rupiah, never a name, a phone number or an email address.
 */
export async function buildCrmMonthTable(db: Kysely<DB>, merchantId: string, slug: string, storeIds: readonly string[] | null, now = new Date()): Promise<ReportTable> {
  const month = await monthNumbers(crmDb(db), merchantId, now, storeIds);
  const row = (label: string, f: { newMembers: number; buyers: number; returning: number; memberRevenue: number }) => ({
    period: label,
    newMembers: f.newMembers,
    buyers: f.buyers,
    returning: f.returning,
    memberRevenue: f.memberRevenue,
  });
  return reportTable({
    id: `crm-month:${day(month.periods.current.from)}`,
    title: "Pelanggan bulan ini",
    generatedAt: now.toISOString(),
    range: { from: day(month.periods.current.from), to: day(now) },
    columns: [
      { key: "period", label: "Periode", type: "text" },
      { key: "newMembers", label: "Anggota baru", type: "integer" },
      { key: "buyers", label: "Pelanggan membeli", type: "integer" },
      { key: "returning", label: "Pelanggan kembali", type: "integer" },
      { key: "memberRevenue", label: "Penjualan anggota", type: "rupiah" },
    ],
    rows: [row("Bulan ini sampai hari ini", month.current), row("Bulan lalu, hari yang sama", month.previous)],
    sourceHref: `/admin/m/${slug}/crm`,
  });
}

export const crmMonthTool = defineAgentTool({
  id: "reports_crm_month",
  description: "Pelanggan bulan ini sampai hari ini dibanding hari yang sama bulan lalu: anggota baru, pelanggan yang membeli, yang kembali, dan penjualan dari anggota. Tanpa nama atau kontak.",
  inputSchema: z.object({}),
  outputSchema: reportTableSchema,
  run: async (_input, context) => buildCrmMonthTable(getDb(), context.merchantId, context.merchantSlug, context.storeIds),
});
