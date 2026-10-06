/**
 * CSV for staff to open in Excel or Google Sheets. The byte order mark makes Excel read the file as
 * UTF-8, so names like "Kopi Susu Gula Aren · Less sugar" and guest comments keep their characters.
 * Rows end in CRLF, as RFC 4180 writes them.
 */
export const CSV_BOM = "﻿";

export type CsvValue = string | number | null | undefined;

/**
 * One cell. A guest writes comments, so text that a spreadsheet would run as a formula (starting
 * with =, +, -, @, tab or carriage return) gets a leading apostrophe and is shown as text instead.
 * Numbers the app produced are written as they are.
 */
export function csvCell(value: CsvValue): string {
  if (value === null || value === undefined) return "";
  let text = typeof value === "number" ? String(value) : value;
  if (typeof value === "string" && /^[=+\-@\t\r]/.test(text)) text = `'${text}`;
  return /[",\r\n;]/.test(text) || text !== text.trim() ? `"${text.replace(/"/g, '""')}"` : text;
}

export function toCsv(header: readonly string[], rows: readonly (readonly CsvValue[])[]): string {
  return CSV_BOM + [header, ...rows].map((row) => row.map(csvCell).join(",")).join("\r\n") + "\r\n";
}
