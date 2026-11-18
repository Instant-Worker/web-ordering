import { z } from "zod";
import { addDays, isDate, parseReportFilter, type ReportFilter } from "@/server/reports/filters";

/** What an agent report may be asked for: "the last N days" (the model does not know today's date) or exact dates. */
export const DEFAULT_AGENT_DAYS = 30;

export const rangeInput = z.object({
  period: z.enum(["this_month", "last_month"]).optional().describe("Isi 'this_month' untuk 'bulan ini' (tanggal 1 sampai hari ini) dan 'last_month' untuk 'bulan lalu' (satu bulan kalender penuh). Jangan hitung tanggalnya sendiri; kosongkan bila pengguna menyebut jumlah hari atau tanggal."),
  days: z.number().int().min(1).max(366).optional().describe("Jumlah hari terakhir sampai hari ini, misalnya 90 untuk '90 hari terakhir'. Isi ini dari pertanyaan; kosong berarti 30 hari terakhir."),
  from: z.string().optional().describe("Tanggal awal, YYYY-MM-DD, hanya bila pengguna menyebut tanggal. Kosong berarti dari 'days'."),
  to: z.string().optional().describe("Tanggal akhir, YYYY-MM-DD, hanya bila pengguna menyebut tanggal. Kosong berarti hari ini."),
});
export type RangeInput = z.infer<typeof rangeInput>;

/** The calendar month a period names: "this_month" runs from the 1st to today, "last_month" is the whole previous month. */
export function periodRange(period: "this_month" | "last_month", today: string): { from: string; to: string } {
  const monthStart = `${today.slice(0, 7)}-01`;
  if (period === "this_month") return { from: monthStart, to: today };
  return { from: addDays(monthStart, -parseInt(addDays(monthStart, -1).slice(8), 10)), to: addDays(monthStart, -1) };
}

/** One call, one range: exact dates win, then a named month, then `days`, then the default of 30 days. */
export function agentFilter(input: RangeInput, today: string): ReportFilter {
  const query = new URLSearchParams();
  if (input.period && !(input.from && isDate(input.from)) && !(input.to && isDate(input.to))) {
    const range = periodRange(input.period, today);
    query.set("from", range.from);
    query.set("to", range.to);
    return parseReportFilter(query, today);
  }
  const to = input.to && isDate(input.to) ? input.to : today;
  if (input.from && isDate(input.from)) query.set("from", input.from);
  else query.set("from", addDays(to, -((input.days ?? DEFAULT_AGENT_DAYS) - 1)));
  query.set("to", to);
  return parseReportFilter(query, today);
}
