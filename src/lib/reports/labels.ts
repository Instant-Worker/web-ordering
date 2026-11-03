import { ORDER_STATUS, PAYMENT_STATUS } from "@/components/counter/format";

/** Words Studio's order list, sales report and their CSV files use for schema values. */

export { ORDER_STATUS, PAYMENT_STATUS };

export const CHANNEL_LABELS: Record<string, string> = {
  dine_in: "Makan di tempat",
  takeaway: "Bawa pulang",
  delivery: "Antar",
  grabfood: "GrabFood",
  gofood: "GoFood",
  shopeefood: "ShopeeFood",
};

export const SOURCE_LABELS: Record<string, string> = {
  web: "Web",
  qr_table: "QR meja",
  kiosk: "Kiosk",
  console: "Kasir",
  aggregator: "Ojol",
  pos: "POS",
  whatsapp: "WhatsApp",
};

export const channelLabel = (code: string) => CHANNEL_LABELS[code] ?? code;
export const orderStatusLabel = (code: string) => ORDER_STATUS[code]?.label ?? code;
export const paymentStatusLabel = (code: string) => PAYMENT_STATUS[code]?.label ?? code;

/** Counter's tones in the CRM chip vocabulary. */
export const statusTone = (tone: string | undefined) => (tone === "ok" ? "good" : tone === "warn" ? "warn" : tone === "bad" ? "bad" : "");

/**
 * How Laporan counts, in the owner's words, once for the page, its CSV and Studio home (#372): sales are
 * paid orders (`SOLD`), while the day close still counts every order that reached the till (`COUNTED`).
 */
export const SALES_RULE =
  "Laporan menghitung pesanan yang sudah dibayar lunas; pesanan yang baru dibayar sebagian masih dihitung belum dibayar. Tutup hari di Counter tetap menghitung semua pesanan yang sampai ke kasir, termasuk yang belum dibayar.";
export const REFUND_RULE =
  "Pesanan yang di-refund penuh tidak masuk penjualan bersih. Uang refund-nya tercatat di Refund dan per metode bayar setelah ditandai selesai; sebelum itu belum tampil di sana.";

const count = new Intl.NumberFormat("id-ID");

/**
 * Studio home's "Penjualan hari ini" line: paid orders (`SOLD`), and the ones still on a bill or unpaid at
 * the counter named beside them, so a store full of open bills never reads as one with no orders
 * (review 5575155018 of #398).
 */
export function todayOrdersText({ orders, unpaidOrders }: { orders: number; unpaidOrders: number }): string {
  if (orders && unpaidOrders) return `${count.format(orders)} pesanan dibayar, ${count.format(unpaidOrders)} belum dibayar`;
  if (orders) return `${count.format(orders)} pesanan dibayar sejauh ini`;
  if (unpaidOrders) return `Belum ada penjualan dibayar. ${count.format(unpaidOrders)} pesanan belum dibayar.`;
  return "Belum ada pesanan hari ini";
}
