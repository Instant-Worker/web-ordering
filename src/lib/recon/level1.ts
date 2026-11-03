/*
 * Level 1 of the reconciliation (ADR-089): one paid Midtrans payment against the signed notifications kept
 * for it. Pure and integer-only; the server module reads the rows and calls this. A pair that cannot be
 * judged says so (perlu dicek) instead of passing as cocok.
 */

export type ReconStatus = "cocok" | "selisih_jumlah" | "perlu_dicek" | "refund_chargeback";
export type ReconReason = "sesuai" | "jumlah_beda" | "jumlah_tidak_terbaca" | "tanpa_notifikasi" | "refund_berhasil" | "status_refund_midtrans";

export interface NotificationFacts {
  /** Midtrans `transaction_status`. */
  status: string;
  /** Midtrans `fraud_status`, if sent. */
  fraud: string | null;
  /** `gross_amount` as whole rupiah, or null when it could not be read. */
  gross: number | null;
}

export interface Level1Input {
  amount: number;
  /** A refund of this payment has succeeded. */
  refunded: boolean;
  notifications: readonly NotificationFacts[];
}

export interface Level1Result {
  status: ReconStatus;
  reason: ReconReason;
  expected: number;
  /** What Midtrans recorded, null when there is no figure. */
  actual: number | null;
  /** actual - expected; 0 when there is no actual. */
  diff: number;
}

const REFUND_STATUSES = new Set(["refund", "partial_refund", "chargeback", "partial_chargeback"]);

/** Midtrans "paid": settlement, or capture that the fraud check accepted. */
const isPaid = (n: NotificationFacts) => n.status === "settlement" || (n.status === "capture" && n.fraud === "accept");

export function classifyLevel1(input: Level1Input): Level1Result {
  const { amount, notifications } = input;
  const result = (status: ReconStatus, reason: ReconReason, actual: number | null): Level1Result => ({
    status,
    reason,
    expected: amount,
    actual,
    diff: actual === null ? 0 : actual - amount,
  });
  const paid = notifications.filter(isPaid);
  const latestPaid = paid.at(-1) ?? null;
  if (input.refunded) return result("refund_chargeback", "refund_berhasil", latestPaid?.gross ?? null);
  if (notifications.some((n) => REFUND_STATUSES.has(n.status))) return result("refund_chargeback", "status_refund_midtrans", latestPaid?.gross ?? null);
  if (!latestPaid) return result("perlu_dicek", "tanpa_notifikasi", null);
  if (latestPaid.gross === null) return result("perlu_dicek", "jumlah_tidak_terbaca", null);
  return latestPaid.gross === amount ? result("cocok", "sesuai", latestPaid.gross) : result("selisih_jumlah", "jumlah_beda", latestPaid.gross);
}

/** Worst first: the order of the list "Perlu perhatian". */
const ATTENTION: Record<ReconStatus, number> = { selisih_jumlah: 0, perlu_dicek: 1, refund_chargeback: 2, cocok: 3 };

export function sortByAttention<T extends { status: ReconStatus }>(rows: readonly T[]): T[] {
  return [...rows].sort((x, y) => ATTENTION[x.status] - ATTENTION[y.status]);
}
