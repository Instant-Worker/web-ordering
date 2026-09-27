/** Dates and counts in the platform console, in Indonesian and Jakarta time. */

const DATE_TIME = new Intl.DateTimeFormat("id-ID", {
  day: "numeric",
  month: "short",
  year: "numeric",
  hour: "2-digit",
  minute: "2-digit",
  timeZone: "Asia/Jakarta",
});

const DATE = new Intl.DateTimeFormat("id-ID", { day: "numeric", month: "short", year: "numeric", timeZone: "Asia/Jakarta" });

export function formatDateTime(date: Date): string {
  return DATE_TIME.format(date);
}

export function formatDate(date: Date): string {
  return DATE.format(date);
}

/** "baru saja", "12 menit lalu", "3 jam lalu", "5 hari lalu", else the date. */
export function formatAgo(date: Date | null, now = new Date()): string {
  if (!date) return "belum pernah";
  const minutes = Math.floor((now.getTime() - date.getTime()) / 60_000);
  if (minutes < 1) return "baru saja";
  if (minutes < 60) return `${minutes} menit lalu`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours} jam lalu`;
  const days = Math.floor(hours / 24);
  if (days < 30) return `${days} hari lalu`;
  return formatDate(date);
}

export const MERCHANT_STATUS_LABEL = {
  active: "Aktif",
  suspended: "Ditangguhkan",
  closed: "Ditutup",
} as const;

export const MERCHANT_STATUS_TONE = {
  active: "success",
  suspended: "warning",
  closed: "danger",
} as const;
