import type { Kysely } from "kysely";
import type { DB } from "@/server/db/types";
import { listKitchenItems, updateKitchenStatus, type KitchenStatus } from "@/server/counter/kitchen";

/*
 * Layar dapur (KDS, FASE3-01): tiket per pesanan dari status dapur per item (ADR-014). Tidak ada tabel
 * baru untuk tiket; hanya batas menit per cabang di store_settings (migrasi 0159).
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

export interface KdsTicket {
  orderId: string;
  orderNo: string;
  queueNumber: string | null;
  channel: string;
  tableCode: string | null;
  orderNote: string | null;
  /** Saat pesanan masuk dapur: yang terbaru dari dipesan, dibayar, dan dilepas (pesanan terjadwal). */
  arrivedAt: Date;
  column: KdsColumn;
  items: { id: string; name: string; qty: number; note: string | null; options: string[]; status: string | null }[];
}

type KitchenRow = Awaited<ReturnType<typeof listKitchenItems>>[number];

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

/** Tiket tertua dulu. Pesanan terjadwal yang belum dilepas ke dapur tidak tampil. */
export function buildTickets(rows: readonly KitchenRow[]): KdsTicket[] {
  const byOrder = new Map<string, KitchenRow[]>();
  for (const row of rows) {
    if (row.kitchenReleaseAt && !row.kitchenReleasedAt) continue;
    byOrder.set(row.orderId, [...(byOrder.get(row.orderId) ?? []), row]);
  }
  return [...byOrder.values()]
    .map((group): KdsTicket => {
      const first = group[0];
      const times = [first.placedAt, first.paidAt, first.kitchenReleasedAt].filter((t): t is Date => t instanceof Date);
      return {
        orderId: first.orderId,
        orderNo: first.orderNo,
        queueNumber: first.queueNumber,
        channel: first.channel,
        tableCode: first.tableCode,
        orderNote: first.orderNote,
        arrivedAt: new Date(Math.max(...times.map((t) => t.getTime()))),
        column: columnOf(group.map((row) => row.status)),
        items: group.map((row) => ({ id: row.id, name: row.name, qty: row.qty, note: row.note, options: row.options, status: row.status })),
      };
    })
    .sort((a, b) => a.arrivedAt.getTime() - b.arrivedAt.getTime());
}

/** Layar dapur dipakai staf dengan `order.kitchen` atau `payment.take` (aturan yang sama dengan Counter), di cabang yang dijangkaunya. */
export function canUseKds(permissions: ReadonlySet<string>, storeId: string, reach: ReadonlySet<string> | null, isPlatformAdmin = false): boolean {
  if (isPlatformAdmin) return true;
  if (!permissions.has("order.kitchen") && !permissions.has("payment.take")) return false;
  return !reach || reach.has(storeId);
}

export async function loadThresholds(db: Kysely<DB>, merchantId: string, storeId: string): Promise<KdsThresholds> {
  const row = await db
    .selectFrom("store_settings as ss")
    .innerJoin("stores as s", "s.id", "ss.store_id")
    .select(["ss.kds_warn_min", "ss.kds_late_min"])
    .where("s.id", "=", storeId)
    .where("s.merchant_id", "=", merchantId)
    .executeTakeFirst();
  return { warnMin: row?.kds_warn_min ?? KDS_DEFAULT_WARN_MIN, lateMin: row?.kds_late_min ?? KDS_DEFAULT_LATE_MIN };
}

export async function loadBoard(db: Kysely<DB>, merchantId: string, storeId: string) {
  const [rows, thresholds] = await Promise.all([
    listKitchenItems({ db, device: { merchantId, storeId } }),
    loadThresholds(db, merchantId, storeId),
  ]);
  return { tickets: buildTickets(rows), thresholds };
}

/** Menyetel batas menit satu cabang; izin `store.write` diperiksa pemanggil. Mengembalikan kalimat galat atau null. */
export async function saveThresholds(db: Kysely<DB>, merchantId: string, storeId: string, limits: KdsThresholds): Promise<string | null> {
  const invalid = thresholdError(limits.warnMin, limits.lateMin);
  if (invalid) return invalid;
  const store = await db.selectFrom("stores").select("id").where("id", "=", storeId).where("merchant_id", "=", merchantId).executeTakeFirst();
  if (!store) return "Cabang tidak ditemukan.";
  await db
    .insertInto("store_settings")
    .values({ store_id: storeId, kds_warn_min: limits.warnMin, kds_late_min: limits.lateMin })
    .onConflict((oc) => oc.column("store_id").doUpdateSet({ kds_warn_min: limits.warnMin, kds_late_min: limits.lateMin }))
    .execute();
  return null;
}

const TARGET: Record<KdsColumn, KitchenStatus> = { baru: "preparing", dimasak: "ready", siap: "served" };

/**
 * Satu ketukan besar memajukan seluruh tiket satu langkah dari kolomnya (Baru jadi Dimasak, dan seterusnya).
 * Item yang sudah lewat langkah itu tidak berubah, jadi ketukan ulang aman (updateKitchenStatus).
 */
export async function advanceTicket(
  db: Kysely<DB>,
  input: { merchantId: string; storeId: string; orderId: string; membershipId: string; permissions: ReadonlySet<string>; now?: Date },
): Promise<{ moved: false } | { moved: true; to: KitchenStatus }> {
  return db.transaction().execute(async (trx) => {
    const items = await trx
      .selectFrom("order_items as oi")
      .innerJoin("orders as o", "o.id", "oi.order_id")
      .select(["oi.id", "oi.kitchen_status"])
      .where("oi.order_id", "=", input.orderId)
      .where("o.store_id", "=", input.storeId)
      .where("o.merchant_id", "=", input.merchantId)
      .where("o.kitchen_awaits_payment", "=", false)
      .where("o.status", "not in", ["cancelled", "expired", "pending_payment"])
      .where("oi.depth", "=", 0)
      .where("oi.kitchen_status", "in", ["queued", "preparing", "ready"])
      .execute();
    if (!items.length) return { moved: false } as const;
    const to = TARGET[columnOf(items.map((item) => item.kitchen_status))];
    await updateKitchenStatus(
      {
        db: trx,
        at: input.now ?? new Date(),
        device: { merchantId: input.merchantId, storeId: input.storeId },
        actor: { membershipId: input.membershipId, permissions: input.permissions },
      },
      { itemIds: items.map((item) => item.id), status: to },
    );
    return { moved: true, to } as const;
  });
}
