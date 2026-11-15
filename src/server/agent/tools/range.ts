import { z } from "zod";
import { addDays, isDate, parseReportFilter, type ReportFilter } from "@/server/reports/filters";

/** What an agent report may be asked for: "the last N days" (the model does not know today's date) or exact dates. */
export const DEFAULT_AGENT_DAYS = 30;

export const rangeInput = z.object({
  days: z.number().int().min(1).max(366).optional().describe("Jumlah hari terakhir sampai hari ini, misalnya 90 untuk '90 hari terakhir'. Isi ini dari pertanyaan; kosong berarti 30 hari terakhir."),
  from: z.string().optional().describe("Tanggal awal, YYYY-MM-DD, hanya bila pengguna menyebut tanggal. Kosong berarti dari 'days'."),
  to: z.string().optional().describe("Tanggal akhir, YYYY-MM-DD, hanya bila pengguna menyebut tanggal. Kosong berarti hari ini."),
});
export type RangeInput = z.infer<typeof rangeInput>;

/** One call, one range: exact dates win, then `days`, then the default of 30 days. */
export function agentFilter(input: RangeInput, today: string): ReportFilter {
  const query = new URLSearchParams();
  const to = input.to && isDate(input.to) ? input.to : today;
  if (input.from && isDate(input.from)) query.set("from", input.from);
  else query.set("from", addDays(to, -((input.days ?? DEFAULT_AGENT_DAYS) - 1)));
  query.set("to", to);
  return parseReportFilter(query, today);
}
