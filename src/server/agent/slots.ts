import { formatRupiah } from "@/lib/printing/layout";
import type { ColumnType, ReportTable } from "./report-table";

/*
 * The model never types a figure (ADR-120). Its text holds slots, `{{fact:totals.net}}`, and the server
 * fills each one from the tool's table, so every number a person reads came from the database and went
 * through `formatRupiah`. A digit left in the free text is a number the model made up: it is refused.
 */

export type Fact = { type: ColumnType; value: string | number };

const SLOT = /\{\{fact:([A-Za-z0-9_.:-]+)\}\}/g;

export class SlotError extends Error {}

/** The facts a table offers: `totals.<column>` and `rows.<index>.<column>`, behind `<ref>.` when given. */
export function factsFromTable(table: ReportTable, ref?: string): Record<string, Fact> {
  const facts: Record<string, Fact> = {};
  const lead = ref ? `${ref}.` : "";
  const add = (prefix: string, row: Record<string, string | number | null>) => {
    for (const column of table.columns) {
      const value = row[column.key];
      if (value !== undefined && value !== null) facts[`${lead}${prefix}.${column.key}`] = { type: column.type, value };
    }
  };
  facts[`${lead}range.from`] = { type: "date", value: table.range.from };
  facts[`${lead}range.to`] = { type: "date", value: table.range.to };
  facts[`${lead}range.days`] = { type: "integer", value: daysBetween(table.range.from, table.range.to) };
  if (table.totals) add("totals", table.totals);
  table.rows.forEach((row, index) => add(`rows.${index}`, row));
  return facts;
}

/** Calendar days in a range, both ends counted. */
function daysBetween(from: string, to: string): number {
  return Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000) + 1;
}

/** The facts of every table a run made, each behind its own `t1.`, `t2.`... */
export function factsFromTables(tables: readonly ReportTable[]): Record<string, Fact> {
  return Object.assign({}, ...tables.map((table, index) => factsFromTable(table, table.ref ?? `t${index + 1}`)));
}

/** A count with dot thousands ("1.250"), not money: no "Rp", and a fraction is a bug. */
function formatCount(value: number): string {
  if (!Number.isInteger(value)) throw new Error("Counts must be integers");
  return value.toString().replace(/\B(?=(\d{3})+(?!\d))/g, ".");
}

export function showFact(fact: Fact): string {
  if (fact.type === "rupiah") return Number(fact.value) < 0 ? `-Rp${formatRupiah(-Number(fact.value))}` : `Rp${formatRupiah(Number(fact.value))}`;
  if (fact.type === "integer") return formatCount(Number(fact.value));
  if (fact.type === "percent") return `${fact.value}%`;
  return String(fact.value);
}

/** Fills the slots; an unknown slot throws, so a wrong id never shows as a blank or a guess. */
export function fillSlots(text: string, facts: Record<string, Fact>): string {
  return text.replace(SLOT, (_, id: string) => {
    const fact = facts[id];
    if (!fact) throw new SlotError(`Unknown fact ${id}`);
    return showFact(fact);
  });
}


/** The model's words with every slot replaced by "[angka]": what memory keeps, so no figure is stored. */
export function scrubSlots(text: string): string {
  return text.replace(SLOT, "[angka]");
}

/** True when the model's own words contain a digit outside a slot. The one name with a digit it may write is PB1: a Pajak answer without it would never pass. */
export function hasLooseNumber(text: string): boolean {
  return /\d/.test(text.replace(SLOT, "").replace(/\bPB1\b/gi, ""));
}

/** A sentence that says how customers or the market usually behave: no table shows that, so the model may not say it. */
const GENERAL_CLAIM = /\b(pembeli|pelanggan|tamu|konsumen|orang|pasar|industri|usaha sejenis|kafe|restoran)\b[^.!?]{0,40}\b(biasanya|umumnya|cenderung|kebanyakan|paling sering)\b|\b(biasanya|umumnya|pada umumnya|kebanyakan|paling sering terjadi)\b[^.!?]{0,40}\b(pembeli|pelanggan|tamu|konsumen|pasar|industri)\b/i;

export function hasGeneralClaim(text: string): boolean {
  return GENERAL_CLAIM.test(text);
}

/** The text to show: slots filled, or a refusal when the model typed a number itself or claimed what no table shows. */
export function narration(text: string, facts: Record<string, Fact>): string {
  if (hasLooseNumber(text)) throw new SlotError("The text holds a number outside a slot");
  if (hasGeneralClaim(text)) throw new SlotError("The text says how customers or the market usually behave, which no table shows");
  return fillSlots(text, facts);
}
