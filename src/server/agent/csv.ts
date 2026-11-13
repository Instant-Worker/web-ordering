import { csvLine } from "@/server/reports/csv";
import type { ReportTable } from "./report-table";

/** The table as CSV lines: labels first, then rows, then the total. Rupiah stay integers; other values are text. */
export function* tableCsvLines(table: ReportTable): Generator<string> {
  yield csvLine(table.columns.map((c) => c.label));
  const line = (row: Record<string, string | number | null>) =>
    csvLine(table.columns.map((c) => (c.type === "rupiah" || c.type === "integer" ? row[c.key] : row[c.key] === null || row[c.key] === undefined ? "" : String(row[c.key]))));
  for (const row of table.rows) yield line(row);
  if (table.totals) yield line(table.totals);
}
