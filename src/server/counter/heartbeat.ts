import { sql, type Kysely } from "kysely";
import type { DB, Json } from "@/server/db/types";
import type { CounterDevice } from "./auth";
import { array, dateTime, object, oneOf, optional, string, type Parser } from "./input";

/*
 * Detak perangkat dan tiket terlambat (KSR-04, ADR-110, keputusan owner 8 Nov 2026 nomor 8).
 *
 * Perangkat melapor tiap 30 detik; ia dianggap terhubung bila detak terakhirnya kurang dari 90 detik
 * (angka usulan, belum diuji dengan layar mati / Doze). Tiket dapur yang belum tercetak 10 menit tidak
 * dicetak otomatis lagi: server menolak klaim otomatisnya, dan staf mencetaknya sendiri.
 */

export const HEARTBEAT_INTERVAL_SEC = 30;
export const DEVICE_ALIVE_SEC = 90;
export const LATE_TICKET_SEC = 10 * 60;

export const PRINTER_STATES = ["ok", "offline", "paper_out", "error", "unknown"] as const;
export type PrinterState = (typeof PRINTER_STATES)[number];

export interface PrinterStatus {
  name: string;
  state: PrinterState;
  detail: string | null;
}

export interface LateTickets {
  count: number;
  /** Paling tua dulu, paling banyak 100. */
  jobIds: string[];
  oldestCreatedAt: Date | null;
}

const printerStatus: Parser<PrinterStatus> = object({
  name: string({ max: 60 }),
  state: oneOf(PRINTER_STATES),
  detail: optional(string({ max: 200 })),
}) as unknown as Parser<PrinterStatus>;

export const heartbeatInput = object({
  appVersion: optional(string({ max: 40 })),
  /** Jam perangkat saat melapor; laporan yang lebih tua dari laporan tersimpan diabaikan. */
  sentAt: dateTime,
  printers: optional(array(printerStatus, { max: 8 })),
});

/** Tiket dapur pertama (bukan cetak ulang) yang menunggu atau gagal dan sudah lewat 10 menit. */
export async function lateTickets(db: Kysely<DB>, storeId: string, now: Date): Promise<LateTickets> {
  const cutoff = new Date(now.getTime() - LATE_TICKET_SEC * 1000);
  const rows = await db
    .selectFrom("print_jobs")
    .select(["id", "created_at"])
    .where("store_id", "=", storeId)
    .where("type", "=", "kitchen_ticket")
    .where("is_reprint", "=", false)
    .where("status", "in", ["queued", "failed"])
    .where("created_at", "<=", cutoff)
    .orderBy("created_at")
    .limit(100)
    .execute();
  const total = await db
    .selectFrom("print_jobs")
    .select(sql<string>`count(*)`.as("n"))
    .where("store_id", "=", storeId)
    .where("type", "=", "kitchen_ticket")
    .where("is_reprint", "=", false)
    .where("status", "in", ["queued", "failed"])
    .where("created_at", "<=", cutoff)
    .executeTakeFirstOrThrow();
  return { count: Number(total.n), jobIds: rows.map((r) => r.id), oldestCreatedAt: rows[0]?.created_at ?? null };
}

export function isLateTicket(job: { type: string; isReprint: boolean; status: string; createdAt: Date }, now: Date): boolean {
  return (
    job.type === "kitchen_ticket" &&
    !job.isReprint &&
    (job.status === "queued" || job.status === "failed") &&
    now.getTime() - job.createdAt.getTime() >= LATE_TICKET_SEC * 1000
  );
}

/**
 * Menyimpan detak perangkat ini. Idempoten: laporan yang sama bisa dikirim ulang, dan laporan dengan
 * `sentAt` lebih tua dari yang tersimpan tidak menimpa yang lebih baru (kirim ulang yang tiba telat).
 * Hanya baris perangkat si pemanggil yang berubah.
 */
export async function recordHeartbeat(
  db: Kysely<DB>,
  device: CounterDevice,
  input: { appVersion?: string; sentAt: Date; printers?: PrinterStatus[] },
  now: Date,
) {
  // A device clock set far ahead must not freeze later reports out.
  const sentAt = input.sentAt > now ? now : input.sentAt;
  const printers = input.printers?.map((p) => ({ name: p.name, state: p.state, detail: p.detail ?? null }));
  await db
    .updateTable("ordering_devices")
    .set({
      heartbeat_at: now,
      heartbeat_sent_at: sentAt,
      last_seen_at: now,
      ...(input.appVersion ? { app_version: input.appVersion } : {}),
      ...(printers ? { printer_status: JSON.stringify(printers) as unknown as Json } : {}),
    })
    .where("id", "=", device.id)
    .where("store_id", "=", device.storeId)
    .where((eb) => eb.or([eb("heartbeat_sent_at", "is", null), eb("heartbeat_sent_at", "<=", sentAt)]))
    .execute();
  return {
    serverTime: now,
    intervalSeconds: HEARTBEAT_INTERVAL_SEC,
    aliveSeconds: DEVICE_ALIVE_SEC,
    lateTickets: await lateTickets(db, device.storeId, now),
  };
}

export interface ConnectedDevice {
  id: string;
  code: string;
  name: string;
  connected: boolean;
  heartbeatAt: Date | null;
  appVersion: string | null;
  printers: PrinterStatus[];
}

/**
 * Perangkat Counter satu cabang dan apakah ia terhubung, untuk Studio. Pemanggil memeriksa izin dan
 * akses cabang lebih dulu; kueri ini tetap berskop merchant dan cabang.
 */
export async function listConnectedDevices(db: Kysely<DB>, merchantId: string, storeId: string, now: Date) {
  const rows = await db
    .selectFrom("ordering_devices as d")
    .innerJoin("stores as s", "s.id", "d.store_id")
    .select(["d.id", "d.code", "d.name", "d.heartbeat_at", "d.app_version", "d.printer_status"])
    .where("s.merchant_id", "=", merchantId)
    .where("d.store_id", "=", storeId)
    .where("d.type", "=", "console")
    .where("d.status", "=", "active")
    .orderBy("d.name")
    .execute();
  const devices: ConnectedDevice[] = rows.map((r) => ({
    id: r.id,
    code: r.code,
    name: r.name,
    connected: r.heartbeat_at !== null && now.getTime() - r.heartbeat_at.getTime() < DEVICE_ALIVE_SEC * 1000,
    heartbeatAt: r.heartbeat_at,
    appVersion: r.app_version,
    printers: Array.isArray(r.printer_status) ? (r.printer_status as unknown as PrinterStatus[]) : [],
  }));
  const online = devices.filter((d) => d.connected);
  return {
    devices,
    connectedDevices: online.length,
    // Hanya printer dari perangkat yang masih terhubung dihitung; laporan lama bisa basi.
    readyPrinters: online.reduce((n, d) => n + d.printers.filter((p) => p.state === "ok").length, 0),
    problemPrinters: online.reduce((n, d) => n + d.printers.filter((p) => p.state !== "ok").length, 0),
  };
}
