import "server-only";
import type { Transaction } from "kysely";
import type { DB } from "@/server/db/types";
import { loadCatalog } from "@/server/counter/catalog";
import { loadStoreRuntime } from "@/server/counter/context";
import { CounterError } from "@/server/counter/errors";
import { buildOrderLines, type ItemInput, type OptionInput } from "@/server/counter/orders";
import { storeOrderingState } from "@/server/stores/availability";
import { getStoreChannels } from "@/server/stores/config";
import { catalogStock, offScheduleLine, shortStock, stockNeeded } from "./sellable";
import { orderStatus, type OrderStatus } from "@/types/ordering";

/*
 * A payment that settles after its order expired ("Waktu bayar habis") is the guest's money, but the
 * order was never a reservation (CLAUDE.md: a cart is not a reservation). Before such an order is
 * revived and sent to the kitchen and the POS, it is checked again as placement would check it now
 * (#366): the store takes orders, its channel is on, and every item is still sold at the price saved
 * on the order. When it is not, the payment is refunded instead (online.ts).
 *
 * Runs inside the transaction that applies the payment, under the order's locks, so it reads the menu
 * as it is at the moment the order would be revived.
 */

export type LateOrderCheck = { ok: true } | { ok: false; reason: "closed" | "unavailable" | "price_changed"; message: string };

/**
 * The opening of why the order was not revived, as staff read it in Studio (Pembayaran > Refund
 * menunggu). Only an expired order reaches this check now: an order its own payment ended is never
 * revived (ADR-074, online.ts `PAYMENT_ENDED_REFUND`). The other wording stays for any other status,
 * so the owner is never told a timeout happened that did not (review of #383).
 */
function lateOpening(status: OrderStatus): string {
  return status === "expired" ? "Pembayaran online masuk setelah waktu bayar habis" : "Pembayaran online masuk setelah pesanan ini berakhir";
}

/** Rebuilds the order's items, as the guest sent them, from its saved rows. Order item ids become the line ids. */
function itemsOf(rows: readonly { id: string; parent_order_item_id: string | null; dish_id: string; customization_option_id: string | null; qty: number; note: string | null }[]): ItemInput[] {
  const children = new Map<string, typeof rows[number][]>();
  for (const row of rows) {
    if (row.parent_order_item_id) children.set(row.parent_order_item_id, [...(children.get(row.parent_order_item_id) ?? []), row]);
  }
  // An option row's qty is per order, multiplied by its parent's units; buildOrderLines takes it per unit.
  const options = (parent: typeof rows[number]): OptionInput[] =>
    (children.get(parent.id) ?? [])
      .filter((row) => row.customization_option_id !== null)
      .map((row) => ({ id: row.id, optionId: row.customization_option_id!, qty: row.qty / parent.qty, note: row.note ?? undefined, options: options(row) }));
  return rows
    .filter((row) => row.parent_order_item_id === null)
    .map((row) => ({ id: row.id, dishId: row.dish_id, qty: row.qty, note: row.note ?? undefined, options: options(row) }));
}

export async function revalidateLateOrder(trx: Transaction<DB>, merchantId: string, orderId: string, now: Date): Promise<LateOrderCheck> {
  const order = await trx
    .selectFrom("orders as o")
    .innerJoin("stores as s", (join) => join.onRef("s.id", "=", "o.store_id").onRef("s.merchant_id", "=", "o.merchant_id"))
    .select(["o.store_id", "o.channel", "o.scheduled_at", "o.status", "s.timezone"])
    .where("o.id", "=", orderId)
    .where("o.merchant_id", "=", merchantId)
    .executeTakeFirstOrThrow();
  const late = lateOpening(orderStatus(order.status));
  const closed: LateOrderCheck = { ok: false, reason: "closed", message: `${late}, saat toko sudah tutup, jadi pesanan tidak diteruskan ke dapur.` };

  const [ordering, channels] = await Promise.all([storeOrderingState(trx, order.store_id, now), getStoreChannels(trx, order.store_id)]);
  if (ordering.mode === "view_only" || !ordering.open) return closed;
  if (!channels.find((c) => c.channel === order.channel)?.isEnabled) return closed;
  // A pickup time that has passed cannot be cooked for any more.
  if (order.scheduled_at && new Date(order.scheduled_at).getTime() <= now.getTime()) {
    return { ok: false, reason: "unavailable", message: `${late}, dan jam ambilnya sudah lewat, jadi pesanan tidak diteruskan ke dapur.` };
  }

  const rows = await trx
    .selectFrom("order_items")
    .select(["id", "parent_order_item_id", "dish_id", "customization_option_id", "qty", "note", "unit_price", "name_snapshot"])
    .where("order_id", "=", orderId)
    .where("voided_at", "is", null)
    .orderBy("depth")
    .orderBy("sort_order")
    .execute();
  const unavailable = (name: string): LateOrderCheck => ({ ok: false, reason: "unavailable", message: `${late}, dan ${name} sudah tidak tersedia, jadi pesanan tidak diteruskan ke dapur.` });
  const [catalog, runtime] = await Promise.all([loadCatalog(trx, merchantId, order.store_id), loadStoreRuntime(trx, order.store_id)]);
  let lines;
  try {
    lines = buildOrderLines(catalog, order.channel, itemsOf(rows), {
      offline: false,
      maxDepth: runtime.maxModifierDepth,
      // A note the guest wrote is neither availability nor price; a later change to the setting does not refuse it.
      allowNotes: true,
      allowOpenPrice: false,
    });
  } catch (error) {
    if (!(error instanceof CounterError)) throw error;
    // A dish or option switched off, sold out, removed, or a choice group whose rules changed: the order cannot be made as paid.
    const lineId = typeof error.details?.lineId === "string" ? error.details.lineId : null;
    return unavailable(rows.find((row) => row.id === lineId)?.name_snapshot ?? "salah satu menunya");
  }
  const offSchedule = await offScheduleLine(trx, catalog, lines, order.timezone, now);
  if (offSchedule) return unavailable(offSchedule.name);
  const short = shortStock(stockNeeded(lines, catalog), catalogStock(catalog), catalog);
  if (short) return unavailable(short.name);

  const saved = new Map(rows.map((row) => [row.id, row]));
  for (const line of lines) {
    const row = saved.get(line.id)!;
    if (line.serverUnitPrice !== Number(row.unit_price)) {
      return { ok: false, reason: "price_changed", message: `${late}, dan harga ${row.name_snapshot} sudah berubah, jadi pesanan tidak diteruskan ke dapur.` };
    }
  }
  return { ok: true };
}
