/*
 * Level 2 of the reconciliation (ADR-089 part b): a paid payment against the lines of the uploaded Midtrans
 * reports. Pure and integer-only. The key is the order id of the report (our payment id), else the transaction
 * id; there is no guess from the amount. A fee is only what the report states (R-REK-10), with tolerance Rp 0.
 */

export type Level2Status = "cocok" | "selisih_jumlah" | "belum_dicairkan" | "menunggu" | "refund_chargeback";
export type Level2Reason = "sesuai" | "jumlah_beda" | "tercatat_dua_kali" | "bersih_tidak_sama" | "sudah_dicairkan" | "belum_ada_di_laporan" | "belum_ada_tanggal_cair" | "refund_berhasil";

export interface SettlementLine {
  id: string;
  kind: "transaction_report" | "payout_report";
  gross: number;
  fee: number | null;
  net: number | null;
  settledOn: string | null;
}

export interface Level2Input {
  amount: number;
  refunded: boolean;
  /** The payment's business date (YYYY-MM-DD) and today's, for the late limit. */
  paidOn: string;
  today: string;
  lateDays: number;
  lines: readonly SettlementLine[];
}

export interface Level2Result {
  status: Level2Status;
  reason: Level2Reason;
  expected: number;
  /** Gross Midtrans reported; null when the payment is not in a report. */
  actual: number | null;
  diff: number;
  fee: number | null;
  net: number | null;
  settledOn: string | null;
}

/** Weekdays after `from` up to and including `to` (Mon to Fri; national holidays are not counted, ADR-089). */
export function businessDaysBetween(from: string, to: string): number {
  const end = Date.parse(`${to}T00:00:00Z`);
  let days = 0;
  for (let t = Date.parse(`${from}T00:00:00Z`) + 86_400_000; t <= end; t += 86_400_000) {
    const dow = new Date(t).getUTCDay();
    if (dow !== 0 && dow !== 6) days += 1;
  }
  return days;
}

export type PaymentGroup = "qris" | "ewallet" | "va" | "card";
/** Group by Midtrans `payment_type`; a report without the column is QRIS, the only method in the first stage. */
export function paymentGroup(paymentType: string | null): PaymentGroup {
  const t = (paymentType ?? "qris").toLowerCase();
  if (/credit|card|kartu/.test(t)) return "card";
  if (/gopay|shopee|dana|ovo|linkaja|ewallet|e-wallet/.test(t)) return "ewallet";
  if (/bank|va|echannel|permata|bca|bni|bri|cimb/.test(t)) return "va";
  return "qris";
}

export function classifyLevel2(input: Level2Input): Level2Result {
  const { amount, lines } = input;
  const blank = { fee: null, net: null, settledOn: null };
  const out = (status: Level2Status, reason: Level2Reason, line: SettlementLine | null): Level2Result => ({
    status,
    reason,
    expected: amount,
    actual: line ? line.gross : null,
    diff: line ? line.gross - amount : 0,
    ...(line ? { fee: line.fee, net: line.net, settledOn: lines.find((l) => l.settledOn)?.settledOn ?? null } : blank),
  });
  // The payout report states what was paid out, so it leads when both reports have the payment.
  const primary = lines.find((l) => l.kind === "payout_report") ?? lines[0] ?? null;
  if (input.refunded) return out("refund_chargeback", "refund_berhasil", primary);
  if (!primary) {
    const late = businessDaysBetween(input.paidOn, input.today) > input.lateDays;
    return out(late ? "belum_dicairkan" : "menunggu", "belum_ada_di_laporan", null);
  }
  // Two different lines of one kind for one payment: the payment is in the report twice.
  const twice = ["transaction_report", "payout_report"].some((k) => lines.filter((l) => l.kind === k).length > 1);
  if (twice) return out("selisih_jumlah", "tercatat_dua_kali", primary);
  if (primary.gross !== amount) return out("selisih_jumlah", "jumlah_beda", primary);
  if (primary.fee !== null && primary.net !== null && primary.gross - primary.fee !== primary.net) return out("selisih_jumlah", "bersih_tidak_sama", primary);
  if (!lines.some((l) => l.settledOn)) {
    const late = businessDaysBetween(input.paidOn, input.today) > input.lateDays;
    return out(late ? "belum_dicairkan" : "menunggu", "belum_ada_tanggal_cair", primary);
  }
  return out("cocok", "sudah_dicairkan", primary);
}

/** Worst first, the order of "Perlu perhatian"; `menunggu` and `cocok` are not for that list. */
export const ATTENTION_L2: Record<Level2Status, number> = { selisih_jumlah: 0, belum_dicairkan: 1, refund_chargeback: 2, menunggu: 3, cocok: 4 };
