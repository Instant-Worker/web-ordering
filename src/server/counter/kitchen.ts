import { requirePermission } from "./auth";
import type { KitchenContext } from "./context";
import { CounterError } from "./errors";
import { setOrderStatus } from "./orders";

/*
 * Kitchen status per item (ADR-014): queued > preparing > ready > served. The database refuses going
 * back; here a request for a step the item already passed is treated as done, so a replayed tap from an
 * offline device changes nothing. The order's own status follows its items.
 */

const RANK: Record<string, number> = { queued: 1, preparing: 2, ready: 3, served: 4, cancelled: 5 };
const FOLLOWS_ITEMS = ["placed", "sent_to_pos", "preparing", "ready"];

export type KitchenStatus = "preparing" | "ready" | "served";

export async function updateKitchenStatus(ctx: KitchenContext, input: { itemIds: string[]; status: KitchenStatus }) {
  // The kitchen moves items, and so does the cashier of a small store who cooks and hands orders over
  // from the order board: taking payments (`payment.take`) is enough for that (ADR-014, #157).
  if (!ctx.actor.permissions.has("payment.take")) requirePermission(ctx.actor, "order.kitchen");
  const items = await ctx.db
    .selectFrom("order_items as oi")
    .innerJoin("orders as o", "o.id", "oi.order_id")
    .select(["oi.id", "oi.order_id", "oi.depth", "oi.kitchen_status"])
    .where("oi.id", "in", input.itemIds)
    .where("o.store_id", "=", ctx.device.storeId)
    .where("o.merchant_id", "=", ctx.device.merchantId)
    .forUpdate()
    .execute();
  for (const id of input.itemIds) {
    const item = items.find((row) => row.id === id);
    if (!item) throw new CounterError("not_found", "Item tidak ditemukan.", { itemId: id });
    if (item.depth !== 0) throw new CounterError("unprocessable", "Status dapur diatur per item, bukan per pilihan.", { itemId: id });
  }

  const moving = items.filter((item) => RANK[item.kitchen_status ?? "queued"] < RANK[input.status]);
  if (moving.length) {
    await ctx.db
      .updateTable("order_items")
      .set({ kitchen_status: input.status, kitchen_updated_by: ctx.actor.membershipId })
      .where("id", "in", moving.map((item) => item.id))
      .execute();
  }
  const orderIds = [...new Set(items.map((item) => item.order_id))];
  for (const orderId of orderIds) await syncOrderWithItems(ctx, orderId);
  return listKitchenItems(ctx, { orderIds });
}

/**
 * The order's status from its items' kitchen statuses: placed > preparing when cooking starts, > ready when
 * every item is ready, > completed when every item is served and nothing is owed. A Rp0 order outside an
 * open bill owes nothing, so it completes without a payment that will never come (#439). An order never
 * moves back from ready because one more item was marked.
 */
export function nextOrderStatus(
  order: { status: string; payment_status: string; grand_total: string | number | bigint; table_session_id: string | null },
  kitchenStatuses: readonly (string | null)[],
) {
  if (!FOLLOWS_ITEMS.includes(order.status) || !kitchenStatuses.length) return order.status;
  const ranks = kitchenStatuses.map((status) => RANK[status ?? "queued"]);
  const lowest = Math.min(...ranks);
  const settled = order.payment_status === "paid" || (order.table_session_id === null && Number(order.grand_total) === 0);
  if (lowest === RANK.served && settled) return "completed";
  if (lowest >= RANK.ready) return "ready";
  if (Math.max(...ranks) >= RANK.preparing && order.status !== "ready") return "preparing";
  return order.status;
}

export async function syncOrderWithItems(ctx: KitchenContext, orderId: string) {
  const order = await ctx.db
    .selectFrom("orders")
    .select(["status", "payment_status", "grand_total", "table_session_id"])
    .where("id", "=", orderId)
    .executeTakeFirstOrThrow();
  if (!FOLLOWS_ITEMS.includes(order.status)) return;
  const items = await ctx.db
    .selectFrom("order_items")
    .select("kitchen_status")
    .where("order_id", "=", orderId)
    .where("depth", "=", 0)
    .where("kitchen_status", "!=", "cancelled")
    .execute();
  const next = nextOrderStatus(order, items.map((item) => item.kitchen_status));
  if (next !== order.status) await setOrderStatus(ctx, orderId, order.status, next, "Status dapur");
}

/** Items the kitchen still has to finish, oldest order first, with their customizations as text. */
export async function listKitchenItems(
  ctx: Pick<KitchenContext, "db" | "device">,
  filter: { orderIds?: string[]; statuses?: string[] } = {},
) {
  let query = ctx.db
    .selectFrom("order_items as oi")
    .innerJoin("orders as o", "o.id", "oi.order_id")
    .leftJoin("dining_tables as t", "t.id", "o.table_id")
    .select([
      "oi.id",
      "oi.order_id",
      "oi.name_snapshot",
      "oi.qty",
      "oi.note",
      "oi.kitchen_status",
      "oi.preparing_at",
      "oi.ready_at",
      "oi.served_at",
      "o.order_no",
      "o.queue_number",
      "o.channel",
      "o.placed_at",
      "o.paid_at",
      "o.kitchen_release_at",
      "o.kitchen_released_at",
      "o.notes as order_note",
      "t.code as table_code",
    ])
    .where("o.store_id", "=", ctx.device.storeId)
    .where("o.merchant_id", "=", ctx.device.merchantId)
    .where("oi.depth", "=", 0);
  if (filter.orderIds) {
    query = query.where("oi.order_id", "in", filter.orderIds.length ? filter.orderIds : ["00000000-0000-0000-0000-000000000000"]);
  } else {
    query = query
      .where("oi.kitchen_status", "in", filter.statuses ?? ["queued", "preparing", "ready"])
      .where("o.status", "not in", ["cancelled", "expired", "pending_payment"])
      // A guest order paid at the counter reaches the kitchen once paid (#442).
      .where("o.kitchen_awaits_payment", "=", false);
  }
  const rows = await query.orderBy("o.placed_at").orderBy("oi.sort_order").limit(500).execute();
  if (!rows.length) return [];

  const children = await ctx.db
    .selectFrom("order_items")
    .select(["id", "parent_order_item_id", "name_snapshot", "qty", "note", "depth"])
    .where("order_id", "in", [...new Set(rows.map((row) => row.order_id))])
    .where("depth", ">", 0)
    .where("voided_at", "is", null)
    .orderBy("depth")
    .orderBy("sort_order")
    .execute();
  const byParent = new Map<string, typeof children>();
  for (const child of children) {
    if (!child.parent_order_item_id) continue;
    byParent.set(child.parent_order_item_id, [...(byParent.get(child.parent_order_item_id) ?? []), child]);
  }
  const describe = (parentId: string, parentQty: number, path: string): string[] =>
    (byParent.get(parentId) ?? []).flatMap((child) => {
      const perUnit = child.qty / parentQty;
      const label = `${path}${perUnit > 1 ? `${perUnit}x ` : ""}${child.name_snapshot}${child.note ? ` (${child.note})` : ""}`;
      return [label, ...describe(child.id, child.qty, `${path}  `)];
    });

  return rows.map((row) => ({
    id: row.id,
    orderId: row.order_id,
    orderNo: row.order_no,
    queueNumber: row.queue_number,
    channel: row.channel,
    tableCode: row.table_code,
    placedAt: row.placed_at,
    paidAt: row.paid_at,
    kitchenReleaseAt: row.kitchen_release_at,
    kitchenReleasedAt: row.kitchen_released_at,
    name: row.name_snapshot,
    qty: row.qty,
    note: row.note,
    orderNote: row.order_note,
    options: describe(row.id, row.qty, ""),
    status: row.kitchen_status,
    preparingAt: row.preparing_at,
    readyAt: row.ready_at,
    servedAt: row.served_at,
  }));
}
