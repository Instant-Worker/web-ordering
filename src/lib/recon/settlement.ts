/*
 * Settlement report rows (ADR-089 part b): a column map says which column of an uploaded CSV holds what, and
 * `normalizeReport` turns the rows into integer-rupiah lines or per-row errors. No column name lives in code:
 * the map comes from the staff member (saved per merchant) or from a preset, which is data. Nothing here knows
 * Midtrans; the provider's presets are in src/server/payments/midtrans/.
 */
import { createHash } from "node:crypto";
import { CsvError, parseCsv } from "./csv";
import { UPLOAD_ERROR_SAMPLE, UPLOAD_MAX_ROWS } from "./limits";
import { parseRupiah, type RupiahFormat } from "./money";

export const DATE_FORMATS = ["DD/MM/YYYY", "YYYY-MM-DD", "DD-MMM-YYYY"] as const;
export type DateFormat = (typeof DATE_FORMATS)[number];
export const REPORT_KINDS = ["transaction_report", "payout_report"] as const;
export type ReportKind = (typeof REPORT_KINDS)[number];

export interface ColumnMap {
  /** Row (1-based) that holds the column titles; rows above it are skipped. */
  headerRow: number;
  /** Header text of each field, matched ignoring case and surrounding spaces. */
  orderId: string | null;
  transactionId: string | null;
  gross: string;
  /** Every listed column is added up (MDR and a transaction fee); none listed = the report has no fee. */
  fees: string[];
  net: string | null;
  settledOn: string | null;
  paymentType: string | null;
  status: string | null;
  thousands: RupiahFormat["thousands"];
  decimal: RupiahFormat["decimal"];
  dateFormat: DateFormat;
}

export interface Line {
  rowNo: number;
  orderId: string | null;
  transactionId: string | null;
  paymentType: string | null;
  gross: number;
  /** null = the report has no figure, never 0 (R-REK-10). */
  fee: number | null;
  net: number | null;
  settledOn: string | null;
  statusRaw: string | null;
  hash: string;
}

export interface RowError {
  row: number;
  reason: string;
}

export interface Normalized {
  rowCount: number;
  lines: Line[];
  errors: RowError[];
  /** Errors beyond the sample are counted but not listed. */
  errorCount: number;
}

const MONTHS: Record<string, number> = { jan: 1, feb: 2, mar: 3, apr: 4, mei: 5, may: 5, jun: 6, jul: 7, agu: 8, aug: 8, ags: 8, sep: 9, okt: 10, oct: 10, nov: 11, des: 12, dec: 12 };

/** A real calendar date as YYYY-MM-DD, or null. A time after the date ("2026-11-02 14:03:00") is ignored. */
export function parseDate(text: string, format: DateFormat): string | null {
  const s = text.trim();
  let y: number, m: number, d: number;
  if (format === "YYYY-MM-DD") {
    const x = /^(\d{4})-(\d{2})-(\d{2})(?:[ T]|$)/.exec(s);
    if (!x) return null;
    [y, m, d] = [+x[1], +x[2], +x[3]];
  } else if (format === "DD/MM/YYYY") {
    const x = /^(\d{1,2})\/(\d{1,2})\/(\d{4})(?:[ T]|$)/.exec(s);
    if (!x) return null;
    [d, m, y] = [+x[1], +x[2], +x[3]];
  } else {
    const x = /^(\d{1,2})-([A-Za-z]{3,4})-(\d{4})(?:[ T]|$)/.exec(s);
    const month = x ? MONTHS[x[2].toLowerCase().slice(0, 3)] : undefined;
    if (!x || !month) return null;
    [d, m, y] = [+x[1], month, +x[3]];
  }
  const date = new Date(Date.UTC(y, m - 1, d));
  if (date.getUTCFullYear() !== y || date.getUTCMonth() !== m - 1 || date.getUTCDate() !== d) return null;
  return date.toISOString().slice(0, 10);
}

const norm = (s: string) => s.trim().toLowerCase();

/** Header cell positions for a map, or the list of titles the file does not have. */
function locate(header: string[], map: ColumnMap): { at: Map<string, number> } | { missing: string[] } {
  const titles = header.map(norm);
  const wanted = [map.orderId, map.transactionId, map.gross, ...map.fees, map.net, map.settledOn, map.paymentType, map.status].filter((t): t is string => Boolean(t));
  const at = new Map<string, number>();
  const missing: string[] = [];
  for (const title of wanted) {
    const i = titles.indexOf(norm(title));
    if (i < 0) missing.push(title);
    else at.set(norm(title), i);
  }
  return missing.length ? { missing } : { at };
}

export function rowHash(source: string, kind: ReportKind, line: Omit<Line, "rowNo" | "hash">): string {
  const fields = [source, kind, line.orderId, line.transactionId, line.paymentType?.toLowerCase() ?? null, line.gross, line.fee, line.net, line.settledOn, line.statusRaw?.toLowerCase() ?? null];
  return createHash("sha256").update(JSON.stringify(fields)).digest("hex");
}

/** Whole-file problems throw CsvError; a bad row becomes an entry in `errors` and the rest still import. */
export function normalizeReport(text: string, map: ColumnMap, source: string, kind: ReportKind): Normalized {
  const table = parseCsv(text);
  const headerAt = map.headerRow - 1;
  const header = table[headerAt];
  if (!header) throw new CsvError(`Baris judul (baris ke-${map.headerRow}) tidak ada di berkas.`);
  const found = locate(header, map);
  if ("missing" in found) {
    const shown = header.map((h) => h.trim()).filter(Boolean).slice(0, 30).join(", ");
    throw new CsvError(`Kolom tidak ditemukan di berkas: ${found.missing.join(", ")}. Judul kolom di berkas: ${shown}. Sesuaikan pemetaan kolom.`);
  }
  const body = table.slice(headerAt + 1);
  if (body.length === 0) throw new CsvError("Berkas hanya berisi judul kolom, tanpa baris data.");
  if (body.length > UPLOAD_MAX_ROWS) throw new CsvError(`Berkas lebih dari ${UPLOAD_MAX_ROWS.toLocaleString("id-ID")} baris. Unggah per periode yang lebih pendek.`);
  const format: RupiahFormat = { thousands: map.thousands, decimal: map.decimal };
  const cell = (row: string[], title: string | null) => (title === null ? "" : (row[found.at.get(norm(title)) ?? -1] ?? "").trim());
  const lines: Line[] = [];
  const errors: RowError[] = [];
  let errorCount = 0;
  const fail = (row: number, reason: string) => {
    errorCount += 1;
    if (errors.length < UPLOAD_ERROR_SAMPLE) errors.push({ row, reason });
  };

  body.forEach((row, i) => {
    const rowNo = headerAt + 2 + i;
    const orderId = cell(row, map.orderId) || null;
    const transactionId = cell(row, map.transactionId) || null;
    if (!orderId && !transactionId) return fail(rowNo, "id pesanan dan id transaksi kosong");
    const grossText = cell(row, map.gross);
    const gross = grossText ? parseRupiah(grossText, format) : null;
    if (gross === null) return fail(rowNo, grossText ? "jumlah kotor bukan rupiah bulat" : "jumlah kotor kosong");
    let net: number | null = null;
    if (map.net && cell(row, map.net)) {
      net = parseRupiah(cell(row, map.net), format);
      if (net === null) return fail(rowNo, "jumlah bersih bukan rupiah bulat");
    }
    let fee: number | null = null;
    for (const title of map.fees) {
      const text = cell(row, title);
      if (!text) continue;
      const part = parseRupiah(text, format);
      if (part === null) return fail(rowNo, `kolom potongan "${title}" bukan rupiah bulat`);
      fee = (fee ?? 0) + part;
    }
    let settledOn: string | null = null;
    if (map.settledOn && cell(row, map.settledOn)) {
      settledOn = parseDate(cell(row, map.settledOn), map.dateFormat);
      if (!settledOn) return fail(rowNo, `tanggal tidak sesuai format ${map.dateFormat}`);
    }
    const base = { orderId, transactionId, paymentType: cell(row, map.paymentType) || null, gross, fee, net, settledOn, statusRaw: cell(row, map.status) || null };
    lines.push({ ...base, rowNo, hash: rowHash(source, kind, base) });
  });
  return { rowCount: body.length, lines, errors, errorCount };
}

const TITLE = /^.{1,100}$/;

/** A map from an untrusted form or stored JSON, or null. */
export function readColumnMap(value: unknown): ColumnMap | null {
  if (typeof value !== "object" || value === null) return null;
  const v = value as Record<string, unknown>;
  const title = (x: unknown): string | null | undefined => (x === null || x === "" || x === undefined ? null : typeof x === "string" && TITLE.test(x.trim()) ? x.trim() : undefined);
  const orderId = title(v.orderId), transactionId = title(v.transactionId), gross = title(v.gross), net = title(v.net);
  const settledOn = title(v.settledOn), paymentType = title(v.paymentType), status = title(v.status);
  if ([orderId, transactionId, gross, net, settledOn, paymentType, status].includes(undefined) || !gross) return null;
  if (!orderId && !transactionId) return null;
  const fees = Array.isArray(v.fees) ? v.fees.map(title) : [];
  if (fees.length > 4 || fees.some((f) => !f)) return null;
  const headerRow = Number(v.headerRow);
  const thousands = v.thousands === "" ? null : v.thousands;
  if (!Number.isInteger(headerRow) || headerRow < 1 || headerRow > 50) return null;
  if (![".", ",", null].includes(thousands as string | null) || ![".", ","].includes(v.decimal as string) || thousands === v.decimal) return null;
  if (!(DATE_FORMATS as readonly unknown[]).includes(v.dateFormat)) return null;
  return {
    headerRow, orderId: orderId ?? null, transactionId: transactionId ?? null, gross, fees: fees as string[], net: net ?? null,
    settledOn: settledOn ?? null, paymentType: paymentType ?? null, status: status ?? null,
    thousands: thousands as ColumnMap["thousands"], decimal: v.decimal as ColumnMap["decimal"], dateFormat: v.dateFormat as DateFormat,
  };
}
