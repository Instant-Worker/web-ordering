import "server-only";
import type { Kysely } from "kysely";
import type { DB } from "@/server/db/types";
import { PRICE_MAX_RUPIAH } from "@/lib/menu/price-input";
import { detectDelimiter, parseCsvPrice, parseCsvRows } from "../csv-draft";
import { MenuError, type Actor } from "../service";
import { isUuid, parseCode, parseName, parseOptionalName } from "../validation";
import { BULK_CELL_MAX_CHARS, BULK_MAX_COLUMNS, BULK_MAX_ROWS, BULK_PASTE_MAX_BYTES } from "./limits";
import { parseBulkOps, type BulkRowOp, type RowIssue, type RowStatus, type StorePatch } from "./ops";
import { listMenuTable, type BulkContext, type MenuTable, type MenuTableRow } from "./table";

/**
 * Pasted rows from Sheets or Excel as operations (ORD2-09 unit 3). Reads only: nothing is saved here, and a bad row
 * never stops the others. The diff and the Rp0 / small-price questions come from `previewBulk` afterwards.
 */

export type PasteField = "id" | "name" | "nameEn" | "basePrice" | "isActive" | "categoryIds" | "position" | "sku" | "plu" | "storePrice" | "isAvailable";

export interface PasteColumn {
  index: number;
  title: string;
  /** Null: the title is not known and the column is left out. */
  field: PasteField | null;
  storeId?: string;
  channel?: string;
}

export interface PasteRow {
  rowRef: string;
  /** The row's line in the sheet; the title line is 1. */
  sheetRow: number;
  /** "error" or "skipped" here; "ready" means nothing wrong was found yet. */
  status: RowStatus;
  dishId: string | null;
  issues: RowIssue[];
}

export interface PasteResult {
  mapping: PasteColumn[];
  ops: BulkRowOp[];
  rows: PasteRow[];
  /** Columns left out, so the owner can correct the mapping or ignore them. */
  warnings: string[];
}

const TITLES: Record<Exclude<PasteField, "storePrice" | "isAvailable">, readonly string[]> = {
  id: ["id"],
  name: ["nama", "nama menu", "nama item", "menu", "item", "name", "produk"],
  nameEn: ["nama (english)", "nama english", "name (english)", "english name", "nama inggris"],
  basePrice: ["harga dasar", "harga", "harga jual", "price", "base price", "harga (rp)"],
  isActive: ["aktif", "status aktif", "active", "tampil", "tampil di menu"],
  categoryIds: ["kategori", "category", "grup", "kelompok"],
  position: ["urutan", "posisi", "order", "position"],
  sku: ["sku", "kode kasir", "kode"],
  plu: ["plu"],
};

const YES = new Set(["ya", "y", "yes", "true", "1", "tersedia", "ada", "aktif", "tampil"]);
const NO = new Set(["tidak", "t", "no", "false", "0", "habis", "nonaktif", "tidak aktif", "sembunyi"]);
const FOLLOW_BASE = new Set(["-", "ikut dasar", "ikut harga dasar"]);

const norm = (text: string) => text.trim().toLowerCase().replace(/\s+/g, " ");
/** `guardFormula` puts an apostrophe before text that looks like a formula; reading it back removes it. */
const unguard = (cell: string) => (/^'\s*[=+\-@]/.test(cell) ? cell.slice(1) : cell);

function mapColumns(header: string[], table: MenuTable, override?: PasteColumn[]): PasteColumn[] {
  if (override) return header.map((title, index) => override.find((c) => c.index === index) ?? { index, title, field: null });
  return header.map((raw, index) => {
    const title = norm(raw);
    for (const [field, names] of Object.entries(TITLES)) if (names.includes(title)) return { index, title: raw, field: field as PasteField };
    const store = /^(harga|tersedia)\s+(.+)$/.exec(title);
    if (store) {
      for (const s of table.stores) {
        for (const channel of s.channels) {
          if (store[2] === norm(`${s.name} ${channel}`)) return { index, title: raw, field: store[1] === "harga" ? "storePrice" : "isAvailable", storeId: s.storeId, channel };
        }
      }
    }
    return { index, title: raw, field: null };
  });
}

function boolOf(cell: string): boolean | null {
  const v = norm(cell);
  return YES.has(v) ? true : NO.has(v) ? false : null;
}

export async function parsePaste(db: Kysely<DB>, actor: Actor, context: BulkContext, input: { text: string; mapping?: PasteColumn[] }): Promise<PasteResult> {
  if (Buffer.byteLength(input.text, "utf8") > BULK_PASTE_MAX_BYTES) throw new MenuError("Terlalu panjang. Maksimal 256 KB sekali tempel. Pecah jadi beberapa tempel.");
  const text = input.text.replace(/^﻿/, "");
  const delimiter = detectDelimiter(text.split(/\r?\n/, 1)[0] ?? "");
  const grid = parseCsvRows(text, delimiter);
  if (grid.length < 2) throw new MenuError("Tempel judul kolom di baris pertama dan isinya di bawahnya.");
  if (grid.length - 1 > BULK_MAX_ROWS) throw new MenuError(`Terlalu panjang. Maksimal ${BULK_MAX_ROWS} baris sekali tempel. Pecah jadi beberapa tempel.`);
  if (grid[0].length > BULK_MAX_COLUMNS) throw new MenuError(`Terlalu banyak kolom. Maksimal ${BULK_MAX_COLUMNS} kolom.`);
  if (grid.some((row) => row.some((cell) => cell.length > BULK_CELL_MAX_CHARS))) throw new MenuError(`Ada sel lebih dari ${BULK_CELL_MAX_CHARS} karakter. Periksa tempelan.`);

  const table = await listMenuTable(db, actor, context);
  const mapping = mapColumns(grid[0], table, input.mapping);
  const column = (field: PasteField) => mapping.find((c) => c.field === field);
  const idColumn = column("id");
  const nameColumn = column("name");
  if (!idColumn && !nameColumn) throw new MenuError('Tidak ada kolom "id" atau "nama" untuk mencocokkan item. Tambahkan salah satunya di baris judul.');
  const warnings = mapping.filter((c) => c.field === null && c.title.trim()).map((c) => `Kolom "${c.title.trim()}" tidak dikenali dan dilewati.`);

  const byId = new Map(table.rows.map((r) => [r.id, r]));
  const byName = new Map<string, MenuTableRow[]>();
  for (const row of table.rows) byName.set(norm(row.name), [...(byName.get(norm(row.name)) ?? []), row]);
  const categoryByName = new Map(table.categories.map((c) => [norm(c.name), c.id]));
  const cell = (row: string[], c: PasteColumn | undefined) => unguard((c ? (row[c.index] ?? "") : "").trim());

  const rows: PasteRow[] = [];
  const ops: BulkRowOp[] = [];
  const seen = new Set<string>();
  for (const [i, line] of grid.slice(1).entries()) {
    const sheetRow = i + 2;
    const rowRef = `baris ${sheetRow}`;
    const issues: RowIssue[] = [];
    const bad = (col: string | null, code: RowIssue["code"], message: string) => issues.push({ rowRef, column: col, code, message });
    let dish: MenuTableRow | undefined;
    const idCell = cell(line, idColumn);
    const nameCell = cell(line, nameColumn);
    if (idCell) {
      dish = isUuid(idCell) ? byId.get(idCell.toLowerCase()) : undefined;
    } else if (nameCell) {
      const found = byName.get(norm(nameCell)) ?? [];
      if (found.length > 1) bad("name", "ambiguous_name", `Ada ${found.length} item bernama "${nameCell}". Pakai kolom id supaya tidak salah item.`);
      else dish = found[0];
    }
    if (!dish && issues.length === 0) {
      rows.push({ rowRef, sheetRow, status: "skipped", dishId: null, issues: [{ rowRef, column: null, code: "not_found", message: "Item tidak ditemukan. Untuk menambah item baru, pakai Impor menu." }] });
      continue;
    }
    if (!dish) {
      rows.push({ rowRef, sheetRow, status: "error", dishId: null, issues });
      continue;
    }
    if (seen.has(dish.id)) {
      rows.push({ rowRef, sheetRow, status: "error", dishId: dish.id, issues: [{ rowRef, column: null, code: "duplicate_row", message: `Item "${dish.name}" muncul dua kali di tempelan.` }] });
      continue;
    }
    seen.add(dish.id);

    const patch: NonNullable<BulkRowOp["dish"]> = {};
    const stores: StorePatch[] = [];
    // A name cell only renames when the row was matched by id; matched by name it is the key.
    if (idCell && nameCell) {
      const name = parseName(nameCell);
      if (name.ok) patch.name = name.value;
      else bad("name", "bad_value", name.error);
    }
    const english = column("nameEn");
    if (english && cell(line, english)) {
      const nameEn = cell(line, english) === "-" ? { ok: true as const, value: null } : parseOptionalName(cell(line, english), "Nama (English)");
      if (nameEn.ok) patch.nameEn = nameEn.value;
      else bad("nameEn", "bad_value", nameEn.error);
    }
    const base = column("basePrice");
    if (base && cell(line, base)) {
      const price = parseCsvPrice(cell(line, base));
      if (price === null) bad("basePrice", "bad_value", `Harga "${cell(line, base)}" tidak terbaca. Tulis angka rupiah, mis. 25000 atau Rp 25.000.`);
      else if (price > PRICE_MAX_RUPIAH) bad("basePrice", "bad_value", "Harga terlalu besar.");
      else patch.basePrice = price;
    }
    const active = column("isActive");
    if (active && cell(line, active)) {
      const value = boolOf(cell(line, active));
      if (value === null) bad("isActive", "bad_value", `"${cell(line, active)}" bukan ya atau tidak.`);
      else patch.isActive = value;
    }
    const categories = column("categoryIds");
    let categoryIds: string[] | undefined;
    if (categories && cell(line, categories)) {
      categoryIds = [];
      for (const name of cell(line, categories).split(/[|;,]/).map(norm).filter(Boolean)) {
        const id = categoryByName.get(name);
        if (id) categoryIds.push(id);
        else bad("categoryIds", "unknown_category", `Kategori "${name}" belum ada. Buat dulu di halaman menu; tempelan tidak membuat kategori.`);
      }
      patch.categoryIds = categoryIds;
    }
    const place = column("position");
    if (place && cell(line, place)) {
      const index = Number(cell(line, place));
      const target = categoryIds?.length === 1 ? categoryIds[0] : dish.categoryIds.length === 1 ? dish.categoryIds[0] : undefined;
      if (!Number.isInteger(index) || index < 1) bad("position", "bad_value", `Urutan "${cell(line, place)}" harus angka bulat mulai dari 1.`);
      else if (!target) bad("position", "bad_value", "Urutan hanya bisa untuk item yang ada di satu kategori.");
      else patch.position = { categoryId: target, index };
    }
    for (const field of ["sku", "plu"] as const) {
      const c = column(field);
      if (!c || !cell(line, c)) continue;
      const code = cell(line, c) === "-" ? { ok: true as const, value: null } : parseCode(cell(line, c), "Kode kasir");
      if (code.ok) patch[field] = code.value;
      else bad(field, "bad_value", code.error);
    }
    for (const c of mapping.filter((m) => m.field === "storePrice" || m.field === "isAvailable")) {
      const raw = cell(line, c);
      if (!raw) continue;
      let store = stores.find((s) => s.storeId === c.storeId && s.channel === c.channel);
      if (!store) stores.push((store = { storeId: c.storeId!, channel: c.channel! }));
      if (c.field === "storePrice") {
        if (FOLLOW_BASE.has(norm(raw))) store.price = null;
        else {
          const price = parseCsvPrice(raw);
          if (price === null || price > PRICE_MAX_RUPIAH) bad("storePrice", "bad_value", `Harga "${raw}" tidak terbaca.`);
          else store.price = price;
        }
      } else {
        const value = boolOf(raw);
        if (value === null) bad("isAvailable", "bad_value", `"${raw}" bukan ya atau tidak.`);
        else store.isAvailable = value;
      }
    }
    const usable = stores.filter((s) => s.price !== undefined || s.isAvailable !== undefined);
    if (issues.length) {
      rows.push({ rowRef, sheetRow, status: "error", dishId: dish.id, issues });
      continue;
    }
    const op: BulkRowOp = { rowRef, dishId: dish.id, ...(Object.keys(patch).length ? { dish: patch } : {}), ...(usable.length ? { stores: usable } : {}) };
    if (!op.dish && !op.stores) {
      rows.push({ rowRef, sheetRow, status: "skipped", dishId: dish.id, issues: [{ rowRef, column: null, code: "unchanged", message: "Tidak ada sel yang diisi untuk diubah." }] });
      continue;
    }
    ops.push(op);
    rows.push({ rowRef, sheetRow, status: "ready", dishId: dish.id, issues: [] });
  }
  if (ops.length) {
    // The same boundary check as every other source; a malformed value here is a bug above, not the owner's row.
    const checked = parseBulkOps(ops, "paste");
    if (!checked.ok) throw new MenuError(checked.error);
    return { mapping, ops: checked.value, rows, warnings };
  }
  return { mapping, ops, rows, warnings };
}
