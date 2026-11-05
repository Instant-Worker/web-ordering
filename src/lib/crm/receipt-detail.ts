import { formatIdr } from "@/lib/ordering/cart";

/**
 * What the struk email shows besides the one sentence: the order's lines, subtotal, discount, fees and
 * total, the order number and the cabang, and the link to the struk. Rupiah are integers; the amounts are
 * formatted here and nowhere else.
 */
export interface ReceiptDetail {
  /** The order number, or a table bill's label. */
  orderNo: string;
  /** The sender name ({{cabang}}). */
  branch: string;
  /** Top-level dishes have depth 0; a customization under one has depth 1 and is shown under it. */
  lines: { name: string; qty: number; lineTotal: number; depth: number; /** A table bill's "Pesanan 2 (A-013)" line: no quantity, no amount. */ heading?: boolean }[];
  subtotal: number;
  discount: number;
  /** Service charge, tax and the like, as the order carries them. */
  fees?: { label: string; amount: number }[];
  total: number;
  /** The link to the struk. */
  link: string;
  /** "Ambil sendiri", "Makan di tempat" or "Meja 7"; absent when the order does not say (nothing is guessed). */
  orderMode?: string;
  /** "QRIS" or "Bayar di kasir"; absent when the order does not say. */
  payment?: string;
}

/** Why a struk cannot be drawn, or null. A struk with no number, total or link is refused, never sent with a hole in it. */
export function receiptDetailError(detail: ReceiptDetail): string | null {
  if (!detail.orderNo.trim()) return "Struk tanpa nomor pesanan.";
  if (!detail.link.trim()) return "Struk tanpa tautan.";
  // The text part prints the link as written, so only a whole https address is allowed (a relative or http one is refused).
  try {
    if (new URL(detail.link).protocol !== "https:" || /\s/.test(detail.link)) return "Tautan struk harus https.";
  } catch {
    return "Tautan struk harus https.";
  }
  if (!Number.isInteger(detail.total) || detail.total < 0) return "Struk tanpa total.";
  if (!detail.lines.some((l) => !l.heading)) return "Struk tanpa item.";
  const fees = (detail.fees ?? []).reduce((sum, f) => sum + f.amount, 0);
  if ([detail.subtotal, detail.discount, fees].every(Number.isInteger) && detail.subtotal - detail.discount + fees !== detail.total) return "Jumlah struk tidak cocok: subtotal, diskon, biaya, dan total harus sama.";
  for (const n of [detail.subtotal, detail.discount, ...detail.lines.map((l) => l.lineTotal), ...(detail.fees ?? []).map((f) => f.amount)]) {
    if (!Number.isInteger(n)) return "Jumlah struk harus rupiah bulat.";
  }
  return null;
}

/** "Pesanan #A-133"; a table bill's label already names the table: "Pesanan Meja 7" (designer review, 4 Nov). */
export const receiptHeading = (detail: ReceiptDetail) => (/^Meja\b/.test(detail.orderNo) ? `Pesanan ${detail.orderNo}` : `Pesanan #${detail.orderNo}`);

/** The two small lines under the heading, only for what the order says. */
export const receiptMeta = (detail: ReceiptDetail): string[] => [
  ...(detail.orderMode?.trim() ? [`Cara pesan: ${detail.orderMode.trim()}`] : []),
  ...(detail.payment?.trim() ? [`Bayar: ${detail.payment.trim()}`] : []),
];

/** The rows below the lines: subtotal, discount (only when there is one), fees, total. */
export function receiptTotals(detail: ReceiptDetail): { label: string; value: string; strong?: boolean }[] {
  return [
    { label: "Subtotal", value: formatIdr(detail.subtotal) },
    ...(detail.discount > 0 ? [{ label: "Diskon", value: `-${formatIdr(detail.discount)}` }] : []),
    ...(detail.fees ?? []).filter((f) => f.amount !== 0).map((f) => ({ label: f.label, value: formatIdr(f.amount) })),
    { label: "Total", value: formatIdr(detail.total), strong: true },
  ];
}

/** The plain-text part of the detail. */
export function receiptDetailText(detail: ReceiptDetail): string {
  const lines = detail.lines.map((l) => (l.heading ? `\n${l.name}` : l.depth > 0 ? `   + ${l.name}${l.lineTotal ? ` ${formatIdr(l.lineTotal)}` : ""}` : `${l.qty} x ${l.name}  ${formatIdr(l.lineTotal)}`));
  const totals = receiptTotals(detail).map((t) => `${t.label}: ${t.value}`);
  return [receiptHeading(detail), ...receiptMeta(detail), "", ...lines, "", ...totals, "", `Lihat struk: ${detail.link}`].join("\n");
}
