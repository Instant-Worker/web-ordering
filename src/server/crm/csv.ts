/**
 * CSV for the CRM report exports (RFC 4180): comma separated, CRLF line ends, UTF-8 with a byte-order
 * mark so Excel reads names with accents and the "Rp" headers correctly.
 */

export const CSV_BOM = "﻿";

export type CsvValue = string | number | null | undefined;

/**
 * One cell. Text that starts with = + - @, after any leading spaces or line breaks, or with a tab, is
 * prefixed with an apostrophe, so a spreadsheet shows it instead of running it as a formula (a
 * customer can type anything into their name). Numbers are written as they are; a negative point
 * amount is a number, not text.
 */
export function csvCell(value: CsvValue): string {
  if (value === null || value === undefined) return "";
  if (typeof value === "number") return Number.isFinite(value) ? String(value) : "";
  let text = value;
  // Spreadsheets skip leading whitespace before reading a formula, so the test does too.
  if (/^\s*[=+\-@]/.test(text) || /^[\t\r]/.test(text)) text = `'${text}`;
  return /[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

export function csvLine(values: readonly CsvValue[]): string {
  return `${values.map(csvCell).join(",")}\r\n`;
}

/** A whole file: byte-order mark, header row, then the rows. */
export function toCsv(header: readonly string[], rows: Iterable<readonly CsvValue[]>): string {
  let out = CSV_BOM + csvLine(header);
  for (const row of rows) out += csvLine(row);
  return out;
}
