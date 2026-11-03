import type { ColumnMap, ReportKind } from "@/lib/recon/settlement";

/*
 * Starting column maps for the Midtrans reports. ASSUMPTION: Midtrans's public documentation does not list the
 * column names of the transaction report or the payout report, and no real sample file has reached the repo
 * yet (servana-integrasi/contoh/ is empty). These titles are the ones the QA sample files assume
 * (servana-qa STU-18) and are a starting point only: staff see them in the form, change them to the titles in
 * their file, and the last map used is saved per merchant. Replace this data with the real titles when the
 * owner's sample files arrive; no code depends on a name.
 */
export const MIDTRANS_SOURCE = "midtrans";

export const MIDTRANS_PRESET_ASSUMED = true;

const base: ColumnMap = {
  headerRow: 1,
  orderId: "order_id",
  transactionId: null,
  gross: "gross",
  fees: ["mdr"],
  net: "net",
  settledOn: "settlement_date",
  paymentType: null,
  status: null,
  thousands: null,
  decimal: ".",
  dateFormat: "YYYY-MM-DD",
};

export const MIDTRANS_PRESETS: Record<ReportKind, ColumnMap> = {
  transaction_report: base,
  payout_report: base,
};

export const REPORT_KIND_LABEL: Record<ReportKind, string> = {
  transaction_report: "Laporan transaksi",
  payout_report: "Payout report",
};
