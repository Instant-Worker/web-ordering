import type { NativePrinterStatus } from "@/lib/printing/bridge";

/*
 * Tiket terlambat dan detak perangkat (KSR-04, ADR-110). Server yang menentukan terlambat (10 menit);
 * layar hanya menampilkan `lateTickets` dari jawaban detak dan menghitung berapa lama yang tertua.
 */

export interface LateTickets {
  count: number;
  /** Paling tua dulu, paling banyak 100. */
  jobIds: string[];
  oldestCreatedAt: string | null;
}

export const NO_LATE: LateTickets = { count: 0, jobIds: [], oldestCreatedAt: null };

export interface HeartbeatAnswer {
  serverTime: string;
  intervalSeconds: number;
  aliveSeconds: number;
  lateTickets: LateTickets;
}

export type PrinterState = "ok" | "offline" | "paper_out" | "error" | "unknown";

export interface PrinterReport {
  name: string;
  state: PrinterState;
  detail?: string;
}

/** Detak tiap 30 detik dan batas hidup 90 detik adalah usulan server; dipakai bila jawaban belum ada. */
export const DEFAULT_HEARTBEAT_SECONDS = 30;
/** Suara terlambat diulang selama masih ada tiket terlambat, sekali per menit. */
export const LATE_ALARM_MS = 60_000;

const OFFLINE_CODES = new Set(["printer_offline", "not_found", "timeout", "busy"]);

/** The printer states the server stores, from what the Android shell says; null when there is no shell. */
export function printerReport(name: string, status: NativePrinterStatus | null): PrinterReport | null {
  if (!status) return null;
  const detail = status.detail ? status.detail.slice(0, 200) : undefined;
  if (status.ready) return { name, state: "ok", detail };
  if (status.problems.includes("paper_out")) return { name, state: "paper_out", detail };
  if (status.problems.some((p) => OFFLINE_CODES.has(p))) return { name, state: "offline", detail };
  if (status.problems.length === 1 && status.problems[0] === "unknown") return { name, state: "unknown", detail };
  return { name, state: "error", detail };
}

export const PRINTER_STATE_LABEL: Record<PrinterState, string> = {
  ok: "Siap",
  offline: "Tidak tersambung",
  paper_out: "Kertas habis",
  error: "Bermasalah",
  unknown: "Belum diketahui",
};

/** Whole minutes since `since`, never negative; 0 when unknown. */
export function minutesSince(since: string | null, now: number): number {
  if (!since) return 0;
  return Math.max(0, Math.floor((now - new Date(since).getTime()) / 60_000));
}

/** "3 tiket terlambat" with the age of the oldest: "tertua 14 menit". */
export function lateSummary(late: LateTickets, now: number): { title: string; detail: string } {
  const minutes = minutesSince(late.oldestCreatedAt, now);
  return {
    title: late.count === 1 ? "1 tiket dapur terlambat" : `${late.count} tiket dapur terlambat`,
    detail: minutes > 0 ? `Belum tercetak, tertua ${minutes} menit.` : "Belum tercetak.",
  };
}

/** Reads the heartbeat answer; anything unexpected counts as no late ticket, so a bad answer never raises the alarm. */
export function readHeartbeat(raw: unknown): HeartbeatAnswer | null {
  if (!raw || typeof raw !== "object") return null;
  const r = raw as Record<string, unknown>;
  const late = r.lateTickets && typeof r.lateTickets === "object" ? (r.lateTickets as Record<string, unknown>) : {};
  const ids = Array.isArray(late.jobIds) ? late.jobIds.filter((id): id is string => typeof id === "string") : [];
  const count = typeof late.count === "number" && Number.isFinite(late.count) && late.count > 0 ? Math.floor(late.count) : 0;
  const interval = typeof r.intervalSeconds === "number" && r.intervalSeconds >= 5 && r.intervalSeconds <= 300 ? r.intervalSeconds : DEFAULT_HEARTBEAT_SECONDS;
  return {
    serverTime: typeof r.serverTime === "string" ? r.serverTime : new Date().toISOString(),
    intervalSeconds: interval,
    aliveSeconds: typeof r.aliveSeconds === "number" && r.aliveSeconds > interval ? r.aliveSeconds : interval * 3,
    lateTickets: { count, jobIds: ids, oldestCreatedAt: count > 0 && typeof late.oldestCreatedAt === "string" ? late.oldestCreatedAt : null },
  };
}
