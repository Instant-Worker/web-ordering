import { z } from "zod";

/*
 * The one shape every agent report takes (AGT-00, ADR-120). A tool returns a table; the server shows the
 * figures, the model only picks the tool and the range and writes a few words around it. Rupiah and
 * counts are integers (CLAUDE.md: IDR is integer rupiah), so a column typed `rupiah` or `integer` with a
 * fraction is a bug and is refused here, not shown.
 */

export const COLUMN_TYPES = ["rupiah", "integer", "percent", "date", "text"] as const;
export type ColumnType = (typeof COLUMN_TYPES)[number];

const cell = z.union([z.string(), z.number(), z.null()]);

export const reportTableSchema = z.object({
  id: z.string().min(1),
  /** Set by the run: `t1`, `t2`... in the order the tables were made, so a slot can name one (`{{fact:t1.totals.net}}`). */
  ref: z.string().optional(),
  title: z.string().min(1),
  generatedAt: z.string(),
  range: z.object({ from: z.string(), to: z.string() }),
  columns: z.array(z.object({ key: z.string().min(1), label: z.string().min(1), type: z.enum(COLUMN_TYPES) })).min(1),
  rows: z.array(z.record(z.string(), cell)),
  totals: z.record(z.string(), cell).optional(),
  /** Set on a table whose figures are a forecast, not a record. The panel shows it as an ESTIMASI card with this method. */
  estimate: z.object({ method: z.string().min(1) }).optional(),
  /** The Studio page the same figures are on, so the owner can check them against it. */
  sourceHref: z.string().startsWith("/"),
});
export type ReportTable = z.infer<typeof reportTableSchema>;

/** Validates the table and its figures; returns it unchanged. */
export function reportTable(table: ReportTable): ReportTable {
  const parsed = reportTableSchema.parse(table);
  const whole = new Set(parsed.columns.filter((c) => c.type === "rupiah" || c.type === "integer").map((c) => c.key));
  for (const row of [...parsed.rows, ...(parsed.totals ? [parsed.totals] : [])]) {
    for (const key of whole) {
      const value = row[key];
      if (value !== undefined && value !== null && !Number.isInteger(value)) throw new Error(`Column ${key} holds ${String(value)}, which is not a whole number`);
    }
  }
  return parsed;
}
