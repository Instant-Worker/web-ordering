import type { Kysely } from "kysely";
import type { DB } from "@/server/db/types";
import { columnOf, KDS_DEFAULT_LATE_MIN, KDS_DEFAULT_WARN_MIN, thresholdError, type KdsColumn, type KdsThresholds } from "@/lib/kds/rules";
import { listKitchenItems, updateKitchenStatus, type KitchenStatus } from "@/server/counter/kitchen";

/*
 * Layar dapur (KDS, FASE3-01): tiket per pesanan dari status dapur per item (ADR-014). Tidak ada tabel
 * baru untuk tiket; hanya batas menit per cabang di store_settings (migrasi 0162).
 */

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

export { columnOf, KDS_DEFAULT_LATE_MIN, KDS_DEFAULT_WARN_MIN, thresholdError, timerLevel } from "@/lib/kds/rules";
export type { KdsColumn, KdsThresholds, TimerLevel } from "@/lib/kds/rules";

const TARGET: Record<KdsColumn, KitchenStatus> = { baru: "preparing", dimasak: "ready", siap: "served" };

/**
 * Satu ketukan besar memajukan seluruh tiket satu langkah dari kolomnya (Baru jadi Dimasak, dan seterusnya).
 * Item yang sudah lewat langkah itu tidak berubah, jadi ketukan ulang aman (updateKitchenStatus).
 */
export async function advanceTicket(
  db: Kysely<DB>,
  input: { merchantId: string; storeId: string; orderId: string; membershipId: string | null; screenId?: string; permissions: ReadonlySet<string>; now?: Date },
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
      // A scheduled order not yet released to the kitchen is not on the board, so a tap cannot move it either.
      .where((eb) => eb.or([eb("o.kitchen_release_at", "is", null), eb("o.kitchen_released_at", "is not", null)]))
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
        actor: { membershipId: input.membershipId, screenId: input.screenId, permissions: input.permissions },
      },
      { itemIds: items.map((item) => item.id), status: to },
    );
    return { moved: true, to } as const;
  });
}

/** What the board client receives: plain values only, so it crosses a server action as it is. */
export interface BoardData {
  tickets: (Omit<KdsTicket, "arrivedAt"> & { arrivedAt: string })[];
  thresholds: KdsThresholds;
  /** The server's clock when this was read, so a tablet with a wrong clock still shows true ages. */
  serverNow: string;
}

export async function loadBoardData(db: Kysely<DB>, merchantId: string, storeId: string, now = new Date()): Promise<BoardData> {
  const { tickets, thresholds } = await loadBoard(db, merchantId, storeId);
  return { tickets: tickets.map((ticket) => ({ ...ticket, arrivedAt: ticket.arrivedAt.toISOString() })), thresholds, serverNow: now.toISOString() };
}
