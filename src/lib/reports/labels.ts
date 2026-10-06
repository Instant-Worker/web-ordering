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
};

export const channelLabel = (code: string) => CHANNEL_LABELS[code] ?? code;
export const orderStatusLabel = (code: string) => ORDER_STATUS[code]?.label ?? code;
export const paymentStatusLabel = (code: string) => PAYMENT_STATUS[code]?.label ?? code;

/** Counter's tones in the CRM chip vocabulary. */
export const statusTone = (tone: string | undefined) => (tone === "ok" ? "good" : tone === "warn" ? "warn" : tone === "bad" ? "bad" : "");
