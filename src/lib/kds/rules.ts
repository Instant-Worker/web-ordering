/*
 * KDS rules both the server and the board in the browser use: the age of a ticket against the store's
 * limits, and the column a ticket sits in. No server imports, so a client component can use it.
 */

/** ASUMSI: angka contoh desain, belum diuji di dapur sungguhan. Tiap cabang bisa menyetelnya. */
export const KDS_DEFAULT_WARN_MIN = 8;
export const KDS_DEFAULT_LATE_MIN = 15;
const MAX_MIN = 240;

export type KdsColumn = "baru" | "dimasak" | "siap";
export type TimerLevel = "ok" | "warn" | "late";

export interface KdsThresholds {
  warnMin: number;
  lateMin: number;
}

/** Null bila angka sah; kalau tidak, kalimat yang menjelaskan langkah berikutnya. */
export function thresholdError(warnMin: number, lateMin: number): string | null {
  const whole = (n: number) => Number.isInteger(n) && n >= 1 && n <= MAX_MIN;
  if (!whole(warnMin) || !whole(lateMin)) return `Isi menit dengan bilangan bulat 1 sampai ${MAX_MIN}.`;
  if (warnMin >= lateMin) return "Batas TERLAMBAT harus lebih besar dari batas HAMPIR.";
  return null;
}

export function timerLevel(arrivedAt: Date, now: Date, limits: KdsThresholds): { seconds: number; level: TimerLevel } {
  const seconds = Math.max(0, Math.floor((now.getTime() - arrivedAt.getTime()) / 1000));
  const level = seconds >= limits.lateMin * 60 ? "late" : seconds >= limits.warnMin * 60 ? "warn" : "ok";
  return { seconds, level };
}

/** Kolom tiket mengikuti item yang paling belakang. */
export function columnOf(statuses: readonly (string | null)[]): KdsColumn {
  if (statuses.some((s) => s === "queued" || s === null)) return "baru";
  if (statuses.some((s) => s === "preparing")) return "dimasak";
  return "siap";
}

