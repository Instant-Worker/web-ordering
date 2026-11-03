/*
 * CSV reader for settlement reports (ADR-089 part b). No dependency: RFC 4180 quotes, CRLF or LF, a delimiter
 * of comma, semicolon or tab taken from the header line, UTF-8 with or without BOM. It knows no provider.
 */
import { UPLOAD_MAX_CELL, UPLOAD_MAX_COLUMNS } from "./limits";

export class CsvError extends Error {}

/** Bytes to text, or a message for staff. UTF-16 and other encodings are refused, not guessed. */
export function decodeCsv(bytes: Uint8Array): string {
  if (bytes.length === 0) throw new CsvError("Berkas kosong.");
  if ((bytes[0] === 0xff && bytes[1] === 0xfe) || (bytes[0] === 0xfe && bytes[1] === 0xff)) {
    throw new CsvError("Berkas berformat UTF-16. Simpan ulang sebagai CSV UTF-8 lalu unggah lagi.");
  }
  if (bytes.includes(0)) throw new CsvError("Berkas ini bukan CSV teks (berisi byte kosong). Pastikan berkasnya .csv, bukan Excel atau gambar.");
  try {
    return new TextDecoder("utf-8", { fatal: true, ignoreBOM: false }).decode(bytes).replace(/^﻿/, "");
  } catch {
    throw new CsvError("Berkas bukan UTF-8. Simpan ulang sebagai CSV UTF-8 lalu unggah lagi.");
  }
}

/** The delimiter that appears most (outside quotes) in the first lines, since a report may start with title lines. */
export function detectDelimiter(text: string): "," | ";" | "\t" {
  const count = { ",": 0, ";": 0, "\t": 0 };
  let quoted = false;
  let lines = 0;
  for (const c of text) {
    if (c === '"') quoted = !quoted;
    else if (!quoted && c in count) count[c as keyof typeof count] += 1;
    else if (!quoted && c === "\n" && (lines += 1) >= 5) break;
  }
  return count[";"] > count[","] && count[";"] >= count["\t"] ? ";" : count["\t"] > count[","] ? "\t" : ",";
}

/** Rows of cells. Blank lines are dropped; a cell or row past the limits is an error for the whole file. */
export function parseCsv(text: string, delimiter = detectDelimiter(text)): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let quoted = false;
  const endCell = () => {
    if (cell.length > UPLOAD_MAX_CELL) throw new CsvError(`Ada sel lebih dari ${UPLOAD_MAX_CELL} huruf. Berkas ini tidak terlihat seperti laporan Midtrans.`);
    row.push(cell);
    if (row.length > UPLOAD_MAX_COLUMNS) throw new CsvError(`Kolom lebih dari ${UPLOAD_MAX_COLUMNS}. Berkas ini tidak terlihat seperti laporan Midtrans.`);
    cell = "";
  };
  const endRow = () => {
    endCell();
    if (row.some((c) => c.trim() !== "")) rows.push(row);
    row = [];
  };
  for (let i = 0; i < text.length; i += 1) {
    const c = text[i];
    if (quoted) {
      if (c === '"' && text[i + 1] === '"') {
        cell += '"';
        i += 1;
      } else if (c === '"') quoted = false;
      else cell += c;
    } else if (c === '"' && cell === "") quoted = true;
    else if (c === delimiter) endCell();
    else if (c === "\n" || c === "\r") {
      if (c === "\r" && text[i + 1] === "\n") i += 1;
      endRow();
    } else cell += c;
  }
  if (quoted) throw new CsvError("Tanda kutip tidak ditutup. Berkas rusak atau bukan CSV.");
  if (cell !== "" || row.length > 0) endRow();
  return rows;
}
