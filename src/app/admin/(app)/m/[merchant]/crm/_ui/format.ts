import { formatIdr } from "@/lib/ordering/cart";

export { formatIdr };

const number = new Intl.NumberFormat("id-ID");
export const formatNumber = (value: number) => number.format(value);

export const formatPercent = (value: number, digits = 0) =>
  new Intl.NumberFormat("id-ID", { style: "percent", maximumFractionDigits: digits }).format(value);

const dateFormat = new Intl.DateTimeFormat("id-ID", { day: "numeric", month: "short", year: "numeric", timeZone: "Asia/Jakarta" });
const dateTimeFormat = new Intl.DateTimeFormat("id-ID", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", timeZone: "Asia/Jakarta" });

export const formatDate = (date: Date | null | undefined) => (date ? dateFormat.format(date) : "-");
export const formatDateTime = (date: Date | null | undefined) => (date ? dateTimeFormat.format(date) : "-");

/** "hari ini", "kemarin", "5 hari lalu", "3 bulan lalu". */
export function formatAgo(date: Date | null | undefined, now = new Date()): string {
  if (!date) return "belum pernah";
  const days = Math.floor((now.getTime() - date.getTime()) / 86_400_000);
  if (days <= 0) return "hari ini";
  if (days === 1) return "kemarin";
  if (days < 30) return `${days} hari lalu`;
  if (days < 365) return `${Math.floor(days / 30)} bulan lalu`;
  return `${Math.floor(days / 365)} tahun lalu`;
}

/** Initials for an avatar: "Rani Putri" → "RP"; no name → "?". */
export function initials(name: string | null | undefined): string {
  const parts = (name ?? "").trim().split(/\s+/).filter(Boolean);
  if (!parts.length) return "?";
  return (parts[0][0] + (parts.length > 1 ? parts[parts.length - 1][0] : "")).toUpperCase();
}

/** A soft, stable avatar colour per customer. */
export function avatarColor(id: string): string {
  let hash = 0;
  for (const char of id) hash = (hash * 31 + char.charCodeAt(0)) | 0;
  return `hsl(${Math.abs(hash) % 360} 55% 88%)`;
}

export const SOURCE_LABELS: Record<string, string> = {
  web: "Web",
  qr_table: "QR meja",
  kiosk: "Kiosk",
  console: "Kasir",
  aggregator: "Ojol",
  pos: "POS",
};

export const LEDGER_LABELS: Record<string, string> = {
  earn: "Dapat dari order",
  bonus: "Bonus",
  restore: "Dikembalikan",
  redeem: "Ditukar",
  expire: "Hangus",
  adjust: "Penyesuaian staf",
  reverse: "Ditarik (batal/refund)",
};

export const MESSAGE_STATUS: Record<string, { label: string; tone: string }> = {
  queued: { label: "Antre", tone: "warn" },
  sent: { label: "Terkirim", tone: "accent" },
  delivered: { label: "Sampai", tone: "good" },
  read: { label: "Dibaca", tone: "good" },
  failed: { label: "Gagal", tone: "bad" },
  suppressed: { label: "Tidak dikirim", tone: "" },
  holdout: { label: "Grup pembanding", tone: "" },
};

export const SUPPRESSED_REASONS: Record<string, string> = {
  no_consent: "belum setuju menerima promo",
  no_address: "tidak ada nomor/email",
  customer_inactive: "profil tidak aktif",
  template_not_approved: "template belum disetujui",
  voucher_unavailable: "voucher tidak aktif",
  campaign_cancelled: "kampanye dibatalkan",
};
