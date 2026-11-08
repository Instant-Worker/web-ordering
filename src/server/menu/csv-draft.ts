/**
 * A menu from a CSV file (saved from Excel or Google Sheets) as a MenuDraft, so it goes through the same
 * review and import as a menu read from a photo (#159, artboard on-3). Only names, prices, categories
 * and descriptions: customization groups are added later in the item editor.
 */
import { flagUncertainPrices, parseMenuDraft, type MenuDraft } from "./draft";

export const CSV_MAX_BYTES = 1024 * 1024;

type Result<T> = { ok: true; value: T } | { ok: false; error: string };

const HEADERS: Record<
  "name" | "price" | "category" | "description",
  readonly string[]
> = {
  name: ["nama", "nama menu", "nama item", "menu", "item", "name", "produk"],
  price: ["harga", "harga jual", "price", "harga (rp)"],
  category: ["kategori", "category", "grup", "kelompok"],
  description: ["deskripsi", "keterangan", "description"],
};

/** Splits CSV text into rows. Handles quotes, doubled quotes, and newlines inside quotes. */
export function parseCsvRows(text: string, delimiter: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (quoted) {
      if (ch === '"' && text[i + 1] === '"') {
        field += '"';
        i++;
      } else if (ch === '"') {
        quoted = false;
      } else {
        field += ch;
      }
    } else if (ch === '"' && field === "") {
      quoted = true;
    } else if (ch === delimiter) {
      row.push(field);
      field = "";
    } else if (ch === "\n" || ch === "\r") {
      if (ch === "\r" && text[i + 1] === "\n") i++;
      row.push(field);
      rows.push(row);
      row = [];
      field = "";
    } else {
      field += ch;
    }
  }
  if (field !== "" || row.length) {
    row.push(field);
    rows.push(row);
  }
  return rows.filter((r) => r.some((cell) => cell.trim() !== ""));
}

/** Excel in Indonesian settings saves with semicolons; the first line says which separator the file uses. */
export function detectDelimiter(firstLine: string): string {
  // Sheets and Excel copy as tab-separated text, so a tab in the title line decides it, even beside commas in a title.
  if (firstLine.includes("\t")) return "\t";
  const counts = [";", ",", "\t"].map(
    (d) => [d, firstLine.split(d).length] as const,
  );
  return counts.sort((a, b) => b[1] - a[1])[0][0];
}

/**
 * A price cell as whole rupiah, or null when it cannot be read as one. "Rp 25.000", "25000", "25,000",
 * "Rp 25.000,00", "25,000.00", "Rp 25.000,-", "25rb" and "25k" are 25000; "25" stays 25 and is flagged
 * for the owner to confirm.
 */
export function parseCsvPrice(raw: string): number | null {
  let cell = raw
    .trim()
    .toLowerCase()
    .replace(/^rp\.?\s*/, "")
    .replace(/\s+/g, "");
  if (!cell) return null;
  const thousands = /^(\d+)(rb|k|ribu)$/.exec(cell);
  if (thousands) return Number(thousands[1]) * 1000;
  // A cell formatted as currency exports with a ",00" or ".00" tail: "25.000,00" (Indonesian settings) or
  // "25,000.00" (English). A ",-" tail ("Rp 25.000,-") is the Indonesian way of writing "no cents". Drop the
  // tail, then read the rest. The tail's separator must not also appear in the rest, so "25.000.00" stays
  // unread instead of being guessed.
  const decimals = /^(.+)([.,])(?:00|-)$/.exec(cell);
  if (decimals) {
    if (decimals[1].includes(decimals[2])) return null;
    cell = decimals[1];
  }
  if (/^\d{1,3}([.,]\d{3})+$/.test(cell))
    return Number(cell.replace(/[.,]/g, ""));
  if (/^\d+$/.test(cell)) return Number(cell);
  return null;
}

export function parseMenuCsv(input: string): Result<MenuDraft> {
  const text = input.replace(/^﻿/, "");
  const firstLine = text.split(/\r?\n/, 1)[0] ?? "";
  const rows = parseCsvRows(text, detectDelimiter(firstLine));
  if (rows.length === 0) return { ok: false, error: "File kosong." };
  const header = rows[0].map((cell) => cell.trim().toLowerCase());
  const column = (key: keyof typeof HEADERS) =>
    header.findIndex((cell) => HEADERS[key].includes(cell));
  const name = column("name");
  if (name < 0)
    return {
      ok: false,
      error:
        'Baris pertama harus berisi judul kolom, minimal "nama" dan "harga".',
    };
  const price = column("price");
  const category = column("category");
  const description = column("description");
  const at = (row: string[], index: number) =>
    index >= 0 ? (row[index] ?? "").trim() : "";

  const parsed = parseMenuDraft({
    dishes: rows.slice(1).map((row) => ({
      name: at(row, name),
      price: price >= 0 ? parseCsvPrice(at(row, price)) : null,
      category: at(row, category) || null,
      description: at(row, description) || null,
      groups: [],
    })),
  });
  if (!parsed.ok) return parsed;
  if (parsed.value.dishes.length === 0)
    return {
      ok: false,
      error:
        "Tidak ada item yang terbaca. Isi kolom nama di bawah baris judul.",
    };
  return { ok: true, value: flagUncertainPrices(parsed.value) };
}
