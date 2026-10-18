/**
 * CSV for Studio exports. Excel reads UTF-8 correctly only with a byte order mark, so every file
 * starts with one. A text field a spreadsheet would run as a formula (a guest name typed as
 * "=HYPERLINK(...)", even after leading spaces) gets a leading apostrophe; amounts are integer rupiah
 * written as plain numbers.
 */

import { guardFormula } from "@/server/csv/formula";

export const CSV_BOM = "﻿";

export type CsvValue = string | number | null | undefined;

export function csvField(value: CsvValue): string {
  if (value === null || value === undefined) return "";
  if (typeof value === "number") {
    if (!Number.isInteger(value)) throw new Error("CSV amounts must be integer rupiah");
    return String(value);
  }
  const text = guardFormula(value);
  // U+2028/U+2029 are line breaks to guardFormula too, so a cell holding one is quoted like CR or LF.
  return /[",\r\n\u2028\u2029]|^\s|\s$/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

export function csvLine(values: readonly CsvValue[]): string {
  return `${values.map(csvField).join(",")}\r\n`;
}

/**
 * A download written while the rows are read, so a long export never sits in memory whole. The first
 * line is read before the response starts: a failing query is a 500, not an empty 200 file. A failure
 * after that aborts the stream, so the browser reports a failed download instead of saving a
 * truncated file as if it were complete.
 */
export async function csvResponse(filename: string, lines: AsyncIterable<string> | Iterable<string>): Promise<Response> {
  const iterator = Symbol.asyncIterator in lines ? lines[Symbol.asyncIterator]() : toAsync(lines[Symbol.iterator]());
  const first = await iterator.next();
  const encoder = new TextEncoder();
  let started = false;
  const stream = new ReadableStream<Uint8Array>({
    async pull(controller) {
      try {
        if (!started) {
          started = true;
          controller.enqueue(encoder.encode(CSV_BOM + (first.done ? "" : first.value)));
          if (first.done) controller.close();
          return;
        }
        const next = await iterator.next();
        if (next.done) controller.close();
        else controller.enqueue(encoder.encode(next.value));
      } catch (error) {
        controller.error(error);
      }
    },
    async cancel() {
      await iterator.return?.();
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

function toAsync(iterator: Iterator<string>): AsyncIterator<string> {
  return { next: async () => iterator.next(), return: async () => iterator.return?.() ?? { done: true, value: undefined } };
}
