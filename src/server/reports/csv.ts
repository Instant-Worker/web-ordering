/**
 * CSV for Studio exports. Excel reads UTF-8 correctly only with a byte order mark, so every file
 * starts with one. A text field a spreadsheet would run as a formula (a guest name typed as
 * "=HYPERLINK(...)") gets a leading apostrophe; amounts are integer rupiah written as plain numbers.
 */

export const CSV_BOM = "﻿";

export type CsvValue = string | number | null | undefined;

export function csvField(value: CsvValue): string {
  if (value === null || value === undefined) return "";
  if (typeof value === "number") {
    if (!Number.isInteger(value)) throw new Error("CSV amounts must be integer rupiah");
    return String(value);
  }
  const text = /^[=+\-@\t\r]/.test(value) ? `'${value}` : value;
  return /[",\r\n]|^\s|\s$/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

export function csvLine(values: readonly CsvValue[]): string {
  return `${values.map(csvField).join(",")}\r\n`;
}

/** A download written while the rows are read, so a long export never sits in memory whole. */
export function csvResponse(filename: string, lines: AsyncIterable<string> | Iterable<string>): Response {
  const encoder = new TextEncoder();
  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      try {
        controller.enqueue(encoder.encode(CSV_BOM));
        for await (const line of lines) controller.enqueue(encoder.encode(line));
        controller.close();
      } catch (error) {
        controller.error(error);
      }
    },
  });
  return new Response(stream, {
    headers: {
      "content-type": "text/csv; charset=utf-8",
      "content-disposition": `attachment; filename="${filename.replace(/[^\w.-]/g, "_")}"`,
      "cache-control": "no-store",
    },
  });
}
