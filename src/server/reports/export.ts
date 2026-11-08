import { channelLabel, chargeBaseLabel, orderStatusLabel, paymentStatusLabel, PB1_NOTICE, PB1_NOTICE_TITLE, PB1_RULE, REFUND_RULE, SALES_RULE, SOURCE_LABELS } from "@/lib/reports/labels";
import { csvLine } from "./csv";
import type { ReportFilter } from "./filters";
import type { OrderRow } from "./orders";
import type { Pb1Report } from "./pb1";
import type { SalesReport } from "./sales";

/** The rows of Studio's CSV downloads. Amounts stay integer rupiah; dates are store business dates. */

const ORDER_HEADER = [
  "Tanggal usaha",
  "Waktu pesan (waktu toko)",
  "Toko",
  "No. pesanan",
  "No. antrean",
  "Cara pesan",
  "Sumber",
  "Status pesanan",
  "Status bayar",
  "Metode bayar",
  "Meja",
  "Nama tamu",
  "Subtotal",
  "Diskon",
  "Catatan diskon",
  "Pajak & biaya",
  "Pembulatan",
  "Total",
];

export async function* orderCsvLines(rows: AsyncIterable<OrderRow>): AsyncGenerator<string> {
  // The first batch is read before the header goes out, so a failing query fails the response.
  const iterator = rows[Symbol.asyncIterator]();
  let next = await iterator.next();
  yield csvLine(ORDER_HEADER);
  for (; !next.done; next = await iterator.next()) {
    const o = next.value;
    yield csvLine([
      o.businessDate,
      o.placedLocal,
      o.storeName,
      o.orderNo,
      o.queueNumber,
      channelLabel(o.channel),
      SOURCE_LABELS[o.source] ?? o.source,
      orderStatusLabel(o.status),
      paymentStatusLabel(o.paymentStatus),
      o.paymentMethods,
      o.tableCode,
      o.customerName,
      o.subtotal,
      o.discountTotal,
      o.discountNotes,
      o.chargeTotal,
      o.roundingAmount,
      o.grandTotal,
    ]);
  }
}

/**
 * The report as one long table: a section column, a name, then a count, a quantity, an amount and
 * refunds where they apply, so it sorts and pivots in a spreadsheet without merged cells.
 */
export function* salesCsvLines(report: SalesReport, filter: ReportFilter, storeName: string): Generator<string> {
  const s = report.summary;
  yield csvLine(["Bagian", "Nama", "Jumlah", "Qty", "Nilai (Rp)", "Refund (Rp)"]);
  yield csvLine(["Filter", `Periode ${filter.from} s/d ${filter.to}`]);
  yield csvLine(["Filter", `Toko: ${storeName}`]);
  yield csvLine(["Filter", `Cara pesan: ${filter.channel ? channelLabel(filter.channel) : "Semua"}`]);
  yield csvLine(["Catatan", SALES_RULE]);
  yield csvLine(["Catatan", REFUND_RULE]);
  yield csvLine(["Catatan", "Per jam memakai jam lokal tiap toko"]);
  yield csvLine(["Ringkasan", "Pesanan dihitung", s.orders]);
  yield csvLine(["Ringkasan", "Pesanan batal", s.cancelledOrders]);
  yield csvLine(["Ringkasan", "Penjualan kotor", null, null, s.gross]);
  yield csvLine(["Ringkasan", "Diskon", null, null, s.discounts]);
  yield csvLine(["Ringkasan", "Pajak & biaya", null, null, s.charges]);
  yield csvLine(["Ringkasan", "Pembulatan", null, null, s.rounding]);
  yield csvLine(["Ringkasan", "Penjualan bersih", null, null, s.net]);
  yield csvLine(["Ringkasan", "Pembayaran diterima", null, null, s.paid, s.refunds]);
  for (const d of report.daily) yield csvLine(["Per hari", d.date, d.orders, null, d.net]);
  for (const r of report.stores) yield csvLine(["Per toko", r.name, r.orders, null, r.net]);
  for (const c of report.channels) yield csvLine(["Per cara pesan", channelLabel(c.channel), c.orders, null, c.net]);
  for (const p of report.payments) yield csvLine(["Per metode bayar", p.name, p.count, null, p.amount, p.refunded]);
  for (const d of report.dishes) yield csvLine(["Per item", d.name, null, d.qty, d.amount]);
  for (const h of report.hours) {
    const hour = String(h.hour).padStart(2, "0");
    yield csvLine(["Per jam", `${hour}:00-${hour}:59`, h.orders, null, h.net]);
  }
}

/**
 * The PB1 report for a tax consultant (#1100): the notice first, then one row per store, rule and
 * rate, and a total row. Amounts are integer rupiah; rates are plain text so the sheet keeps "7.5".
 */
export function* pb1CsvLines(report: Pb1Report, filter: ReportFilter, storeName: string): Generator<string> {
  yield csvLine([`${PB1_NOTICE_TITLE}. ${PB1_NOTICE}`]);
  yield csvLine([PB1_RULE]);
  yield csvLine([`Periode ${filter.from} s/d ${filter.to}. Toko: ${storeName}. Cara pesan: ${filter.channel ? channelLabel(filter.channel) : "Semua"}.`]);
  yield csvLine([]);
  yield csvLine(["Toko", "Aturan pajak", "Kode", "Tarif (%)", "Dasar hitung", "Cara hitung", "Pesanan (per aturan)", "Dasar pajak (Rp)", "Pajak (Rp)"]);
  for (const l of report.lines) {
    yield csvLine([l.storeName, l.name, l.code, l.rate, chargeBaseLabel(l.base), l.isInclusive ? "Sudah termasuk di harga" : "Ditambahkan ke total", l.orders, l.baseAmount, l.taxAmount]);
  }
  yield csvLine(["Jumlah", null, null, null, null, null, report.taxedOrders, report.baseAmount, report.taxAmount]);
}
