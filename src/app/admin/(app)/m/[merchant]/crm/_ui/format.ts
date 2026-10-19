import { formatIdr } from "@/lib/ordering/cart";

export { formatIdr };

const number = new Intl.NumberFormat("id-ID");
export const formatNumber = (value: number) => number.format(value);

export const formatPercent = (value: number, digits = 0) =>
  new Intl.NumberFormat("id-ID", { style: "percent", maximumFractionDigits: digits }).format(value);

const dateFormat =new Intl.DateTimeFormat("id-ID", { day: "numeric", month: "short", year: "numeric", timeZone: "Asia/Jakarta" });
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

/**
 * "Ringkasan orang ini" (#400 unit 9, design crm-3): one sentence of visits, last visit and spend.
 * The store is named only when the caller knows where the last visit was.
 */
export function customerSummary(
  facts: { orderCount: number; lastOrderAt: Date | null; lastStoreName: string | null; totalSpent: number },
  now = new Date(),
): string {
  if (facts.orderCount <= 0) return "Belum pernah memesan.";
  const ago = facts.lastOrderAt ? `, terakhir ${formatAgo(facts.lastOrderAt, now)}${facts.lastStoreName ? ` di ${facts.lastStoreName}` : ""}` : "";
  return `Datang ${formatNumber(facts.orderCount)} kali${ago}. Total belanja ${formatIdr(facts.totalSpent)}.`;
}

/** "Yang disukai: Kopi Susu (9×), Croissant (5×)": dishes ordered, most first, at most three. */
export function favouritesLine(items: readonly { name: string; orderCount: number }[]): string | null {
  const ordered = items
    .filter((item) => item.orderCount > 0)
    .sort((a, b) => b.orderCount - a.orderCount)
    .slice(0, 3);
  if (!ordered.length) return null;
  return `Yang disukai: ${ordered.map((item) => `${item.name} (${formatNumber(item.orderCount)}×)`).join(", ")}`;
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

export { SOURCE_LABELS } from "@/lib/reports/labels";

export { LEDGER_LABELS } from "@/server/crm/labels";

export const MESSAGE_STATUS: Record<string, { label: string; tone: string }> = {
  queued: { label: "Menunggu dikirim", tone: "warn" },
  sent: { label: "Terkirim", tone: "accent" },
  delivered: { label: "Sampai", tone: "good" },
  read: { label: "Dibaca", tone: "good" },
  failed: { label: "Gagal", tone: "bad" },
  suppressed: { label: "Tidak dikirim", tone: "" },
  holdout: { label: "Sengaja tidak dikirimi", tone: "" },
};

export const SUPPRESSED_REASONS: Record<string, string> = {
  no_consent: "tidak setuju terima promo",
  no_address: "tanpa nomor atau email",
  customer_inactive: "profil tidak aktif",
  template_not_approved: "isi pesan belum disetujui",
  voucher_unavailable: "voucher tidak aktif",
  campaign_cancelled: "promo dibatalkan",
  promo_cap: "sudah menerima promo minggu ini",
};
