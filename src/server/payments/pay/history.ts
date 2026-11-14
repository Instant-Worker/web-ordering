import "server-only";
import { PaymentProviderError } from "@/lib/integrations/payment-provider";
import type { Kysely } from "kysely";
import type { DB } from "@/server/db/types";
import { isUuid } from "@/server/menu/validation";
import { GUEST_LEFT_PAYMENT } from "@/server/payments/online";

/** The time ranges of the history filter: rolling windows, so no store time zone decides where a day starts. */
export const HISTORY_RANGES = [
  { value: "24h", label: "24 jam", ms: 24 * 3_600_000 },
  { value: "7d", label: "7 hari", ms: 7 * 24 * 3_600_000 },
  { value: "30d", label: "30 hari", ms: 30 * 24 * 3_600_000 },
] as const;
export type HistoryRange = (typeof HISTORY_RANGES)[number]["value"];

export const parseRange = (value: string | undefined): HistoryRange => HISTORY_RANGES.find((r) => r.value === value)?.value ?? "7d";
export const rangeStart = (range: HistoryRange, now: number): Date => new Date(now - HISTORY_RANGES.find((r) => r.value === range)!.ms);

/** The four chips of the design; the colour always comes with the text. */
export type StatusChip = { label: string; tone: "ok" | "wait" | "back" | "fail" };

export function statusChip(status: string): StatusChip {
  switch (status) {
    case "paid":
      return { label: "Berhasil", tone: "ok" };
    case "created":
    case "pending":
      return { label: "Menunggu", tone: "wait" };
    case "refunded":
      return { label: "Dikembalikan", tone: "back" };
    case "partially_refunded":
      return { label: "Dikembalikan sebagian", tone: "back" };
    default:
      return { label: "Gagal", tone: "fail" };
  }
}

/** The status filter's choices and the Pay statuses each one lists. */
export const STATUS_FILTERS = [
  { value: "", label: "Semua status" },
  { value: "paid", label: "Berhasil" },
  { value: "created,pending", label: "Menunggu" },
  { value: "refunded,partially_refunded", label: "Dikembalikan" },
  { value: "failed,expired,cancelled", label: "Gagal" },
] as const;
export const parseStatusFilter = (value: string | undefined): string => STATUS_FILTERS.find((s) => s.value === value)?.value ?? "";

const METHOD_LABELS: Record<string, string> = { qris: "QRIS", cashier: "Kasir" };
export const methodLabel = (method: string): string => METHOD_LABELS[method] ?? method.replace(/^(va|ewallet)_/, "").toUpperCase();

/** What a refund may still return: what the gateway took, minus refunds that are not failed. */
export function refundable(paid: number, refunds: readonly { amount: number; status: string }[]): number {
  return Math.max(0, paid - refunds.filter((r) => r.status !== "failed").reduce((sum, r) => sum + r.amount, 0));
}

/** Refund reasons staff pick from; Pay keeps the label as the reason text. */
export const REFUND_REASONS = ["Pesanan dibatalkan", "Salah pesanan", "Bayar dua kali", "Pesanan tidak bisa dibuat", "Lainnya"] as const;

/**
 * Pay knows a payment by the id Order gave it (its `reference`). This maps those ids to the order number guests and
 * staff know; a payment of a table bill has no single order and reads "Tagihan meja".
 */
export async function orderNumbers(db: Kysely<DB>, merchantId: string, references: readonly string[]): Promise<Map<string, string>> {
  const ids = [...new Set(references.filter(isUuid))];
  if (ids.length === 0) return new Map();
  const rows = await db
    .selectFrom("payments as p")
    .leftJoin("orders as o", (join) => join.onRef("o.id", "=", "p.order_id").on("o.merchant_id", "=", merchantId))
    .select(["p.id", "p.table_session_id", "o.order_no"])
    .where("p.id", "in", ids)
    .execute();
  return new Map(rows.map((r) => [r.id, r.order_no ?? (r.table_session_id ? "Tagihan meja" : "-")]));
}

/**
 * The rupiah staff typed for a refund, or null when it is not a whole number of at least Rp1 (empty, zero, negative, text, decimal).
 * Digits only, so a minus sign is refused here instead of being stripped into a positive amount.
 */
export function parseRefundAmount(raw: string): number | null {
  const text = raw.trim();
  if (!/^\d{1,15}$/.test(text)) return null;
  const amount = Number(text);
  return amount >= 1 ? amount : null;
}

/** What Studio says about a payment the guest closed by leaving its page. */
export const LEFT_BY_GUEST_TEXT = "Dibatalkan tamu: keluar dari halaman bayar.";

/** Which of these payments the guest closed by leaving the payment page (Pay's own reason text does not say who). */
export async function guestLeftPayments(db: Kysely<DB>, merchantId: string, references: readonly string[]): Promise<Set<string>> {
  const ids = [...new Set(references.filter(isUuid))];
  if (ids.length === 0) return new Set();
  const rows = await db
    .selectFrom("payments as p")
    .innerJoin("orders as o", "o.id", "p.order_id")
    .select("p.id")
    .where("o.merchant_id", "=", merchantId)
    .where("p.id", "in", ids)
    .where("p.provider_status", "=", GUEST_LEFT_PAYMENT)
    .execute();
  return new Set(rows.map((r) => r.id));
}

/** What is wrong with a refund note, or null. A note is a transfer reference: nine digits in a row is an account or phone number, which Servana does not keep. */
export function noteProblem(note: string): string | null {
  if (note.length > 200) return "Catatan terlalu panjang (maksimal 200 huruf).";
  if (/\d{9,}/.test(note.replace(/[\s.-]/g, ""))) return "Jangan tulis nomor rekening atau e-wallet. Cukup referensi transfer.";
  return null;
}

/** Gives a slow Pay call a deadline for the whole page, so Studio shows "tidak bisa dihubungi" instead of hanging. */
export function withDeadline<T>(work: Promise<T>, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout>;
  const late = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new PaymentProviderError("Servana Pay did not answer in time", true, { status: 504, code: "timeout" })), ms);
  });
  return Promise.race([work, late]).finally(() => clearTimeout(timer));
}
