import { sql } from "kysely";
import { requirePermission } from "./auth";
import type { Catalog } from "./catalog";
import type { CounterContext } from "./context";
import { CounterError, notFound } from "./errors";
import type { OrderLine } from "./orders";

/*
 * Finished-goods stock per store (canned drinks, pastries); ingredients used by recipes are in
 * src/server/costing (ADR-051). Every change is a `stock_movements` row; a trigger keeps
 * `store_stock.qty_on_hand` in step.
 */

export const offlineColumns = (ctx: CounterContext) => ({
  device_id: ctx.device.id,
  device_created_at: ctx.offline ? ctx.at : null,
  synced_at: ctx.offline ? ctx.now : null,
  created_at: ctx.at,
});

/**
 * One `sale` movement per sold line whose dish tracks stock. Online, a dish that would go below zero
 * while it sells out automatically is refused; offline, the sale already happened and stock may go
 * negative until someone counts it.
 */
export async function recordSaleStock(ctx: CounterContext, lines: readonly OrderLine[], catalog: Catalog, shiftId: string) {
  const tracked = lines.filter((line) => catalog.dishes.get(line.dishId)?.trackStock);
  if (!tracked.length) return;

  const needed = new Map<string, number>();
  for (const line of tracked) needed.set(line.dishId, (needed.get(line.dishId) ?? 0) + line.qty);

  if (!ctx.offline) {
    const stock = await ctx.db
      .selectFrom("store_stock")
      .select(["dish_id", "qty_on_hand", "auto_sold_out"])
      .where("store_id", "=", ctx.device.storeId)
      .where("dish_id", "in", [...needed.keys()])
      .forUpdate()
      .execute();
    for (const [dishId, qty] of needed) {
      const row = stock.find((s) => s.dish_id === dishId);
      const onHand = Number(row?.qty_on_hand ?? 0);
      if ((row?.auto_sold_out ?? true) && onHand < qty) {
        const name = catalog.dishes.get(dishId)?.name ?? "Menu";
        throw new CounterError("unavailable", `Stok ${name} tinggal ${onHand}.`, { dishId, onHand, needed: qty });
      }
    }
  }

  await ctx.db
    .insertInto("stock_movements")
    .values(
      tracked.map((line) => ({
        store_id: ctx.device.storeId,
        dish_id: line.dishId,
        type: "sale",
        qty: String(-line.qty),
        order_item_id: line.id,
        shift_id: shiftId,
        created_by: ctx.actor.membershipId,
        ...offlineColumns(ctx),
      })),
    )
    .execute();
}

/** Puts back what the given order items took from stock, once: an item already returned is skipped. */
export async function returnVoidedStock(ctx: CounterContext, orderId: string, itemIds: readonly string[], type: "sale_void" | "refund") {
  if (!itemIds.length) return;
  const net = await ctx.db
    .selectFrom("stock_movements as m")
    .innerJoin("order_items as oi", "oi.id", "m.order_item_id")
    .select(["m.order_item_id", "m.dish_id", "m.shift_id", sql<string>`sum(m.qty)`.as("net")])
    .where("oi.order_id", "=", orderId)
    .where("m.order_item_id", "in", [...itemIds])
    .where("m.store_id", "=", ctx.device.storeId)
    .groupBy(["m.order_item_id", "m.dish_id", "m.shift_id"])
    .execute();
  const back = net.filter((row) => Number(row.net) < 0);
  if (!back.length) return;
  await ctx.db
    .insertInto("stock_movements")
    .values(
      back.map((row) => ({
        store_id: ctx.device.storeId,
        dish_id: row.dish_id,
        type,
        qty: String(-Number(row.net)),
        order_item_id: row.order_item_id,
        shift_id: row.shift_id,
        created_by: ctx.actor.membershipId,
        ...offlineColumns(ctx),
      })),
    )
    .execute();
}

async function trackedDish(ctx: CounterContext, dishId: string) {
  const dish = await ctx.db
    .selectFrom("dishes")
    .select(["id", "name", "track_stock"])
    .where("id", "=", dishId)
    .where("merchant_id", "=", ctx.device.merchantId)
    .where("deleted_at", "is", null)
    .executeTakeFirst();
  if (!dish) throw notFound("Menu");
  if (!dish.track_stock) {
    throw new CounterError("unprocessable", `${dish.name} tidak dihitung stoknya. Aktifkan hitung stok di Servana Studio.`, { dishId });
  }
  return dish;
}

async function currentShiftId(ctx: CounterContext): Promise<string | null> {
  const shift = await ctx.db
    .selectFrom("cashier_shifts")
    .select("id")
    .where("device_id", "=", ctx.device.id)
    .where("status", "=", "open")
    .executeTakeFirst();
  return shift?.id ?? null;
}

export type ManualMovementType = "stock_in" | "stock_out" | "waste" | "adjustment";

/** Stock in (delivery), stock out, waste, or a signed adjustment. `qty` is positive except for adjustments. */
export async function recordStockMovement(
  ctx: CounterContext,
  input: { id: string; dishId: string; type: ManualMovementType; qty: string; reason?: string; unitCost?: number },
) {
  requirePermission(ctx.actor, "stock.manage");
  await trackedDish(ctx, input.dishId);
  const amount = Number(input.qty);
  if (input.type !== "adjustment" && amount <= 0) throw new CounterError("invalid_input", "qty: harus lebih dari nol");
  if (input.type !== "stock_in" && !input.reason) throw new CounterError("invalid_input", "reason: wajib untuk stok keluar, rusak dan penyesuaian");
  const signed = input.type === "stock_out" || input.type === "waste" ? -amount : amount;

  await ctx.db
    .insertInto("stock_movements")
    .values({
      id: input.id,
      store_id: ctx.device.storeId,
      dish_id: input.dishId,
      type: input.type,
      qty: signed.toFixed(3),
      unit_cost: input.unitCost ?? null,
      reason: input.reason ?? null,
      shift_id: await currentShiftId(ctx),
      created_by: ctx.actor.membershipId,
      ...offlineColumns(ctx),
    })
    .execute();
  return stockOf(ctx, input.dishId);
}

/** A stock count: records the difference between what is on the shelf and what the system thinks. */
export async function recordStockCount(ctx: CounterContext, input: { id: string; dishId: string; countedQty: string; reason?: string }) {
  requirePermission(ctx.actor, "stock.manage");
  await trackedDish(ctx, input.dishId);
  const row = await ctx.db
    .selectFrom("store_stock")
    .select("qty_on_hand")
    .where("store_id", "=", ctx.device.storeId)
    .where("dish_id", "=", input.dishId)
    .forUpdate()
    .executeTakeFirst();
  const diff = Number(input.countedQty) - Number(row?.qty_on_hand ?? 0);
  if (Math.abs(diff) >= 0.0005) {
    await ctx.db
      .insertInto("stock_movements")
      .values({
        id: input.id,
        store_id: ctx.device.storeId,
        dish_id: input.dishId,
        type: "opname",
        qty: diff.toFixed(3),
        reason: input.reason ?? "Stok opname",
        shift_id: await currentShiftId(ctx),
        created_by: ctx.actor.membershipId,
        ...offlineColumns(ctx),
      })
      .execute();
  }
  return stockOf(ctx, input.dishId);
}

export async function updateStockSettings(
  ctx: CounterContext,
  input: { dishId: string; lowStockAt?: string | null; autoSoldOut?: boolean },
) {
  requirePermission(ctx.actor, "stock.manage");
  await trackedDish(ctx, input.dishId);
  const values = {
    ...(input.lowStockAt !== undefined ? { low_stock_at: input.lowStockAt } : {}),
    ...(input.autoSoldOut !== undefined ? { auto_sold_out: input.autoSoldOut } : {}),
  };
  await ctx.db
    .insertInto("store_stock")
    .values({ store_id: ctx.device.storeId, dish_id: input.dishId, ...values })
    .onConflict((oc) => oc.columns(["store_id", "dish_id"]).doUpdateSet({ ...values, updated_at: ctx.now }))
    .execute();
  return stockOf(ctx, input.dishId);
}

async function stockOf(ctx: Pick<CounterContext, "db" | "device">, dishId: string) {
  const [item] = await listStock(ctx, dishId);
  return item;
}

/** Every dish that tracks stock at the store, with what is on hand and whether it is running low. */
export async function listStock(ctx: Pick<CounterContext, "db" | "device">, dishId?: string) {
  let query = ctx.db
    .selectFrom("dishes as d")
    .leftJoin("store_stock as s", (join) => join.onRef("s.dish_id", "=", "d.id").on("s.store_id", "=", ctx.device.storeId))
    .select(["d.id", "d.name", "s.qty_on_hand", "s.low_stock_at", "s.auto_sold_out", "s.updated_at"])
    .where("d.merchant_id", "=", ctx.device.merchantId)
    .where("d.track_stock", "=", true)
    .where("d.deleted_at", "is", null);
  if (dishId) query = query.where("d.id", "=", dishId);
  const rows = await query.orderBy("d.name").execute();
  return rows.map((row) => {
    const onHand = Number(row.qty_on_hand ?? 0);
    const lowAt = row.low_stock_at === null ? null : Number(row.low_stock_at);
    return {
      dishId: row.id,
      name: row.name,
      qtyOnHand: onHand,
      lowStockAt: lowAt,
      autoSoldOut: row.auto_sold_out ?? true,
      isLow: lowAt !== null && onHand <= lowAt,
      isSoldOut: (row.auto_sold_out ?? true) && onHand <= 0,
      updatedAt: row.updated_at,
    };
  });
}

export async function listStockMovements(ctx: Pick<CounterContext, "db" | "device">, dishId: string, limit = 50) {
  const rows = await ctx.db
    .selectFrom("stock_movements as m")
    .innerJoin("dishes as d", "d.id", "m.dish_id")
    .select(["m.id", "m.type", "m.qty", "m.reason", "m.order_item_id", "m.created_by", "m.created_at"])
    .where("m.store_id", "=", ctx.device.storeId)
    .where("m.dish_id", "=", dishId)
    .where("d.merchant_id", "=", ctx.device.merchantId)
    .orderBy("m.created_at", "desc")
    .limit(limit)
    .execute();
  return rows.map((row) => ({ ...row, qty: Number(row.qty) }));
}
