/*
 * What the cashier types on the stock screen (KSR-06), checked before it is sent. The server checks again
 * (`stock.movement`, `stock.count`); this only says what is wrong in words the cashier can act on, and
 * keeps stock from going below zero (owner, 8 Nov 2026): out and waste never exceed what is on hand.
 */

export type StockAction = "stock_in" | "stock_out" | "waste" | "count";

export const STOCK_ACTION_LABEL: Record<StockAction, string> = {
  stock_in: "Masuk",
  stock_out: "Keluar",
  waste: "Buang",
  count: "Hitung ulang",
};

/** Keluar and Buang say why (the server refuses them without a reason). */
export const REASON_REQUIRED: Record<StockAction, boolean> = { stock_in: false, stock_out: true, waste: true, count: false };

export const REASON_CHIPS: Partial<Record<StockAction, string[]>> = {
  stock_out: ["Dipakai sendiri", "Dikembalikan ke pemasok", "Dipindah"],
  waste: ["Rusak", "Kedaluwarsa", "Tumpah"],
};

/** "2,5" and "2.5" both mean two and a half; up to three decimals, as the server stores them. */
export function parseQty(text: string): string | null {
  const t = text.trim().replace(",", ".");
  return /^\d{1,9}(\.\d{1,3})?$/.test(t) ? String(Number(t)) : null;
}

/** "12", "2,5": at most three decimals, none when whole. */
export function formatQty(n: number): string {
  return new Intl.NumberFormat("id-ID", { maximumFractionDigits: 3 }).format(n);
}

export type StockCheck = { ok: true; qty: string } | { ok: false; message: string };

export function checkStock(action: StockAction, qtyText: string, onHand: number, reason: string): StockCheck {
  const qty = parseQty(qtyText);
  if (qty === null) return { ok: false, message: "Isi jumlah dengan angka, paling banyak 3 angka di belakang koma." };
  const n = Number(qty);
  if (action !== "count" && n <= 0) return { ok: false, message: "Jumlah harus lebih dari nol." };
  if ((action === "stock_out" || action === "waste") && n > onHand) {
    return { ok: false, message: `Stok hanya ${formatQty(onHand)}. ${STOCK_ACTION_LABEL[action]} tidak boleh lebih dari itu.` };
  }
  if (REASON_REQUIRED[action] && !reason.trim()) return { ok: false, message: "Tulis alasannya, misalnya pilih salah satu di bawah." };
  return { ok: true, qty };
}

/** The difference a count would record: what was counted less what the system holds. */
export function countDifference(qtyText: string, onHand: number): number | null {
  const qty = parseQty(qtyText);
  return qty === null ? null : Math.round((Number(qty) - onHand) * 1000) / 1000;
}
