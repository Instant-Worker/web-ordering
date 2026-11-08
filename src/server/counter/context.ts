import { sql, type Kysely } from "kysely";
import type { DB } from "@/server/db/types";
import type { CounterActor, CounterDevice } from "./auth";
import { CounterError } from "./errors";
import { businessDateAt } from "./time";

/** Everything a Counter command runs with. `db` is the command's transaction. */
export interface CounterContext {
  db: Kysely<DB>;
  device: CounterDevice;
  actor: CounterActor;
  /** Server time. */
  now: Date;
  /** When it happened: the device clock for an offline command, otherwise the server time. */
  at: Date;
  /** The command was done without a connection and arrived through sync. */
  offline: boolean;
  /** Public base URL of Servana Order, for printed table QR codes. */
  orderBaseUrl: string | null;
}

/** What the kitchen commands use. Studio's kitchen screen (KDS) has no device, so it passes just these. */
export interface KitchenContext {
  db: Kysely<DB>;
  at: Date;
  device: Pick<CounterDevice, "storeId" | "merchantId">;
  /** `membershipId` is null for a kitchen screen (no staff member); `screenId` then names it in the order history. */
  actor: Pick<CounterActor, "permissions"> & { membershipId: string | null; screenId?: string };
}

export interface StoreRuntime {
  timezone: string;
  businessDayCutoff: string;
  orderNumberMode: string;
  queuePrefix: string;
  queueStart: number;
  queueReset: string;
  maxModifierDepth: number;
  allowItemNotes: boolean;
  /** "Jumlah maksimal per item" in Studio: the most of one dish an order may hold, across its lines; guest and Counter orders both check it (#272). */
  maxQtyPerItem: number;
}

export async function loadStoreRuntime(db: Kysely<DB>, storeId: string): Promise<StoreRuntime> {
  const row = await db
    .selectFrom("stores as s")
    .innerJoin("merchant_settings as ms", "ms.merchant_id", "s.merchant_id")
    .leftJoin("store_settings as ss", "ss.store_id", "s.id")
    .select([
      "s.timezone",
      sql<string>`coalesce(ss.business_day_cutoff, ms.business_day_cutoff)::text`.as("cutoff"),
      sql<string>`coalesce(ss.order_number_mode, ms.order_number_mode)`.as("orderNumberMode"),
      sql<string>`coalesce(ss.queue_prefix, ms.queue_prefix)`.as("queuePrefix"),
      sql<number>`coalesce(ss.queue_start, ms.queue_start)`.as("queueStart"),
      sql<string>`coalesce(ss.queue_reset, ms.queue_reset)`.as("queueReset"),
      sql<boolean>`coalesce(ss.allow_item_notes, ms.allow_item_notes)`.as("allowItemNotes"),
      "ms.max_modifier_depth",
      sql<number>`coalesce(ss.max_qty_per_item, ms.max_qty_per_item)`.as("maxQtyPerItem"),
    ])
    .where("s.id", "=", storeId)
    .executeTakeFirst();
  if (!row) throw new CounterError("not_found", "Toko tidak ditemukan.");
  return {
    timezone: row.timezone,
    businessDayCutoff: row.cutoff,
    orderNumberMode: row.orderNumberMode,
    queuePrefix: row.queuePrefix,
    queueStart: row.queueStart,
    queueReset: row.queueReset,
    maxModifierDepth: row.max_modifier_depth,
    allowItemNotes: row.allowItemNotes,
    maxQtyPerItem: row.maxQtyPerItem,
  };
}

export function businessDate(runtime: StoreRuntime, at: Date): string {
  return businessDateAt(at, runtime.timezone, runtime.businessDayCutoff);
}

/** The shift open on this device, or an error: money and orders on Counter always belong to a shift. */
export async function requireOpenShift(ctx: CounterContext): Promise<{ id: string; businessDate: string }> {
  const shift = await ctx.db
    .selectFrom("cashier_shifts")
    .select(["id", sql<string>`business_date::text`.as("businessDate")])
    .where("device_id", "=", ctx.device.id)
    .where("store_id", "=", ctx.device.storeId)
    .where("status", "=", "open")
    .executeTakeFirst();
  if (!shift) throw new CounterError("invalid_state", "Buka shift dulu sebelum menerima pesanan atau pembayaran.", { reason: "no_open_shift" });
  return shift;
}

/**
 * The shift a sale, payment or cash movement belongs to. Online it is the shift open on the device.
 * Offline the device names the shift it was working in: that shift may have been closed before the
 * work reached the server, and the work still belongs to it.
 * Only a shift of this device at this store is accepted. Without a named shift, offline work falls
 * back to the shift open now.
 */
export async function requireShift(
  ctx: CounterContext,
  shiftId: string | undefined,
): Promise<{ id: string; businessDate: string; status: string }> {
  if (!ctx.offline || !shiftId) {
    const open = await requireOpenShift(ctx);
    if (shiftId && shiftId !== open.id) {
      throw new CounterError("invalid_state", "Shift ini sudah ditutup. Muat ulang shift yang terbuka.", { reason: "shift_closed", shiftId });
    }
    return { ...open, status: "open" };
  }
  const shift = await ctx.db
    .selectFrom("cashier_shifts")
    .select(["id", sql<string>`business_date::text`.as("businessDate"), "status"])
    .where("id", "=", shiftId)
    .where("device_id", "=", ctx.device.id)
    .where("store_id", "=", ctx.device.storeId)
    // Held until the command commits, so a close running at the same time counts this work or waits for it.
    .forUpdate()
    .executeTakeFirst();
  if (!shift) throw new CounterError("not_found", "Shift ini tidak ada di perangkat ini.", { shiftId });
  return shift;
}
