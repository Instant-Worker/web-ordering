import { formatRupiah } from "@/lib/printing/layout";

/** "Rp 25.000" for the screen. Amounts are integer rupiah everywhere in Counter. */
export function rupiah(amount: number): string {
  return amount < 0 ? `−Rp ${formatRupiah(-amount)}` : `Rp ${formatRupiah(amount)}`;
}

export function timeOf(iso: string | null, timeZone: string): string {
  if (!iso) return "";
  return new Intl.DateTimeFormat("id-ID", { hour: "2-digit", minute: "2-digit", timeZone }).format(new Date(iso));
}

/**
 * The day of a pickup time at the store: "hari ini", "besok" or "Rab, 7 Okt"; with the time in front
 * unless `dayOnly` ("09.00 hari ini").
 */
export function pickupOf(iso: string, timeZone: string, today: string, dayOnly = false): string {
  const date = new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date(iso));
  const next = new Date(`${today}T00:00:00Z`);
  next.setUTCDate(next.getUTCDate() + 1);
  const day =
    date === today
      ? "hari ini"
      : date === next.toISOString().slice(0, 10)
        ? "besok"
        : new Intl.DateTimeFormat("id-ID", { weekday: "short", day: "numeric", month: "short", timeZone }).format(new Date(iso));
  return dayOnly ? day : `${timeOf(iso, timeZone)} ${day}`;
}

/** Digits typed on a keypad or in a field, as integer rupiah; anything else is ignored. */
export function parseRupiah(text: string): number {
  const digits = text.replace(/\D/g, "").slice(0, 12);
  return digits ? Number(digits) : 0;
}

export const CHANNEL_LABEL = { dine_in: "Makan di sini", takeaway: "Bawa pulang" } as const;

export const ORDER_STATUS: Record<string, { label: string; tone: "ok" | "warn" | "bad" | "" }> = {
  pending_payment: { label: "Menunggu bayar", tone: "warn" },
  placed: { label: "Masuk", tone: "warn" },
  sent_to_pos: { label: "Terkirim", tone: "warn" },
  preparing: { label: "Disiapkan", tone: "warn" },
  ready: { label: "Siap", tone: "ok" },
  completed: { label: "Selesai", tone: "ok" },
  cancelled: { label: "Batal", tone: "bad" },
  expired: { label: "Kedaluwarsa", tone: "bad" },
  refunded: { label: "Dikembalikan", tone: "bad" },
  pos_failed: { label: "Belum masuk POS · perlu dicek", tone: "bad" },
};

export const PAYMENT_STATUS: Record<string, { label: string; tone: "ok" | "warn" | "bad" | "" }> = {
  paid: { label: "Lunas", tone: "ok" },
  unpaid: { label: "Belum bayar", tone: "warn" },
  on_bill: { label: "Di bill meja", tone: "" },
  pay_at_counter: { label: "Bayar di kasir", tone: "warn" },
  pending: { label: "Menunggu", tone: "warn" },
  paid_by_partner: { label: "Dibayar mitra", tone: "ok" },
  partially_refunded: { label: "Refund sebagian", tone: "bad" },
  refunded: { label: "Dikembalikan", tone: "bad" },
};

/** The payment tag of an order: "Tidak perlu bayar" when the server says it owes nothing (#534), else its payment status. */
export function paymentTag(order: { paymentStatus: string; nothingDue: boolean }): { label: string; tone: "ok" | "warn" | "bad" | "" } {
  if (order.nothingDue) return { label: "Tidak perlu bayar", tone: "ok" };
  return PAYMENT_STATUS[order.paymentStatus] ?? { label: order.paymentStatus, tone: "" };
}

/** The fields of an order line the screen needs to price it: an item and its customizations. */
export interface PricedLine {
  name: string;
  qty: number;
  lineTotal: number;
  voided: boolean;
  options: readonly PricedLine[];
}

/**
 * What a line costs with everything chosen under it: the dish's own line total plus each customization's,
 * at every level. Customizations are their own order items (ADR-014), so the dish row alone leaves them out.
 */
export function lineAmount(line: PricedLine): number {
  if (line.voided) return 0;
  return line.lineTotal + line.options.reduce((sum, option) => sum + lineAmount(option), 0);
}

/** The customizations under a line, one per row: "Telur + Rp 4.000"; nested ones are indented with their parent's name. */
export function optionLines(options: readonly PricedLine[], path = ""): { label: string; extra: number }[] {
  return options.flatMap((o) => {
    const label = `${path}${o.qty > 1 ? `${o.qty}× ` : ""}${o.name}`;
    return [{ label, extra: o.voided ? 0 : o.lineTotal }, ...optionLines(o.options, `${label} › `)];
  });
}
