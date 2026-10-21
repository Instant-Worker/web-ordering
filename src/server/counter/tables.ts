import { sql, type Kysely } from "kysely";
import type { DB } from "@/server/db/types";
import { lockKey, requirePermission } from "./auth";
import type { CounterContext } from "./context";
import { CounterError, notFound } from "./errors";
import { realOrder } from "@/server/order/test-orders";
import { getOrder } from "./orders";
import { businessDateAt } from "./time";

/*
 * Tables and their open bills (table sessions). A table has at most one open bill; each round the
 * cashier or a guest orders is its own order on that bill, and the bill is paid once at the end
 * (open bill), in one or several payments.
 */

export async function listTables(ctx: Pick<CounterContext, "db" | "device"> & { now?: Date }) {
  const rows = await ctx.db
    .selectFrom("dining_tables as t")
    .leftJoin("table_sessions as s", (join) =>
      join.onRef("s.table_id", "=", "t.id").on("s.status", "in", ["open", "bill_requested", "paid"]),
    )
    .select([
      "t.id",
      "t.code",
      "t.area",
      "t.capacity",
      "s.id as session_id",
      "s.status as session_status",
      "s.guest_count",
      "s.opened_at",
      "s.grand_total",
      sql<number>`(SELECT count(*)::int FROM orders o WHERE o.table_session_id = s.id AND o.status <> 'cancelled' AND ${realOrder("o")})`.as("order_count"),
    ])
    .where("t.store_id", "=", ctx.device.storeId)
    .where("t.is_active", "=", true)
    .orderBy("t.area")
    .orderBy(sql`length(t.code)`)
    .orderBy("t.code")
    .execute();
  // A guest who ordered from the table QR on a pay-per-order or pay-at-counter channel has an order on
  // the table but no bill; until it is completed or cancelled the table is not free.
  // With the store's clock, so an order left from an earlier business day is named with its day (#227).
  const loose = await ctx.db
    .selectFrom("orders as o")
    .innerJoin("stores as st", "st.id", "o.store_id")
    .leftJoin("store_settings as ss", "ss.store_id", "o.store_id")
    .leftJoin("merchant_settings as ms", "ms.merchant_id", "o.merchant_id")
    .select([
      "o.id",
      "o.table_id",
      "o.order_no",
      "o.grand_total",
      sql<string>`o.business_date::text`.as("business_date"),
      "st.timezone",
      sql<string | null>`coalesce(ss.business_day_cutoff, ms.business_day_cutoff)::text`.as("cutoff"),
    ])
    .where("o.store_id", "=", ctx.device.storeId)
    .where("o.merchant_id", "=", ctx.device.merchantId)
    .where("o.table_id", "is not", null)
    .where("o.table_session_id", "is", null)
    .where("o.status", "not in", ["pending_payment", "cancelled", "expired", "refunded", "completed"])
    .orderBy("o.placed_at")
    .execute();
  const now = ctx.now ?? new Date();
  const openOrders = new Map<string, { id: string; orderNo: string; grandTotal: number; businessDate: string; today: string }[]>();
  for (const order of loose) {
    const list = openOrders.get(order.table_id!) ?? [];
    list.push({
      id: order.id,
      orderNo: order.order_no,
      grandTotal: Number(order.grand_total),
      businessDate: order.business_date,
      today: businessDateAt(now, order.timezone, order.cutoff ?? "00:00"),
    });
    openOrders.set(order.table_id!, list);
  }
  return rows.map((row) => ({
    id: row.id,
    code: row.code,
    area: row.area,
    capacity: row.capacity,
    /** Open orders on the table outside a bill, oldest first. */
    openOrders: openOrders.get(row.id) ?? [],
    session: row.session_id
      ? {
          id: row.session_id,
          status: row.session_status,
          guestCount: row.guest_count,
          openedAt: row.opened_at,
          grandTotal: Number(row.grand_total),
          orderCount: row.order_count,
        }
      : null,
  }));
}

async function activeTable(ctx: CounterContext, tableId: string) {
  const table = await ctx.db
    .selectFrom("dining_tables")
    .select(["id", "code"])
    .where("id", "=", tableId)
    .where("store_id", "=", ctx.device.storeId)
    .where("is_active", "=", true)
    .executeTakeFirst();
  if (!table) throw notFound("Meja");
  return table;
}

/** A table left with a paid bill is free once it is closed; one still being paid for is taken. */
async function occupiedBy(ctx: CounterContext, tableId: string) {
  return ctx.db
    .selectFrom("table_sessions")
    .select(["id", "status"])
    .where("table_id", "=", tableId)
    .where("status", "in", ["open", "bill_requested", "paid"])
    .executeTakeFirst();
}

export async function openTableSession(ctx: CounterContext, input: { id: string; tableId: string; guestCount?: number }) {
  requirePermission(ctx.actor, "table.manage");
  const table = await activeTable(ctx, input.tableId);
  await lockKey(ctx.db, `table:${table.id}`);
  const taken = await occupiedBy(ctx, table.id);
  if (taken) {
    throw new CounterError("invalid_state", `Meja ${table.code} masih terpakai.`, { tableSessionId: taken.id, status: taken.status });
  }
  await ctx.db
    .insertInto("table_sessions")
    .values({
      id: input.id,
      store_id: ctx.device.storeId,
      table_id: table.id,
      status: "open",
      guest_count: input.guestCount ?? null,
      opened_via: "console",
      opened_by: ctx.actor.membershipId,
      opened_at: ctx.at,
      device_id: ctx.device.id,
      device_created_at: ctx.offline ? ctx.at : null,
      synced_at: ctx.offline ? ctx.now : null,
    })
    .execute();
  return getTableSession(ctx.db, ctx.device.storeId, input.id, ctx.now);
}

async function lockSession(ctx: CounterContext, sessionId: string) {
  await lockKey(ctx.db, `session:${sessionId}`);
  const session = await ctx.db
    .selectFrom("table_sessions")
    .selectAll()
    .where("id", "=", sessionId)
    .where("store_id", "=", ctx.device.storeId)
    .forUpdate()
    .executeTakeFirst();
  if (!session) throw notFound("Bill meja");
  return session;
}

export async function moveTableSession(ctx: CounterContext, input: { tableSessionId: string; toTableId: string }) {
  requirePermission(ctx.actor, "table.manage");
  const session = await lockSession(ctx, input.tableSessionId);
  if (session.table_id === input.toTableId) return getTableSession(ctx.db, ctx.device.storeId, session.id, ctx.now);
  if (!["open", "bill_requested"].includes(session.status)) {
    throw new CounterError("invalid_state", "Bill meja ini sudah ditutup.", { status: session.status });
  }
  const target = await activeTable(ctx, input.toTableId);
  await lockKey(ctx.db, `table:${target.id}`);
  const taken = await occupiedBy(ctx, target.id);
  if (taken) throw new CounterError("invalid_state", `Meja ${target.code} masih terpakai.`, { tableSessionId: taken.id });

  await ctx.db
    .updateTable("table_sessions")
    .set({ table_id: target.id, moved_from_table_id: session.table_id })
    .where("id", "=", session.id)
    .execute();
  await ctx.db.updateTable("orders").set({ table_id: target.id }).where("table_session_id", "=", session.id).execute();
  return getTableSession(ctx.db, ctx.device.storeId, session.id, ctx.now);
}

export async function requestBill(ctx: CounterContext, input: { tableSessionId: string }) {
  requirePermission(ctx.actor, "table.manage");
  const session = await lockSession(ctx, input.tableSessionId);
  if (session.status === "open") {
    await ctx.db.updateTable("table_sessions").set({ status: "bill_requested" }).where("id", "=", session.id).execute();
  } else if (session.status !== "bill_requested") {
    throw new CounterError("invalid_state", "Bill meja ini sudah ditutup.", { status: session.status });
  }
  return getTableSession(ctx.db, ctx.device.storeId, session.id, ctx.now);
}

/**
 * Frees the table. A paid bill closes; a bill with nothing ordered (or only cancelled orders) is
 * cancelled; a bill with orders but nothing owed (only Rp0 rounds, or comped to Rp0) is settled, its
 * orders paid and sent to the POS, then closed, which needs `payment.take` too (#556); a bill with money
 * still owed stays open.
 */
export async function closeTableSession(ctx: CounterContext, input: { tableSessionId: string; reason?: string }) {
  requirePermission(ctx.actor, "table.manage");
  const session = await lockSession(ctx, input.tableSessionId);
  if (session.status === "closed" || session.status === "cancelled") return getTableSession(ctx.db, ctx.device.storeId, session.id, ctx.now);

  let paid = session.status === "paid";
  if (!paid) {
    const live = await ctx.db
      .selectFrom("orders")
      .select("id")
      .where("table_session_id", "=", session.id)
      .where("status", "!=", "cancelled")
      // A test order is not owed money, so it does not hold the bill open (review 5588463811 of #528).
      .where(realOrder("orders"))
      .executeTakeFirst();
    if (live) {
      // Imported here: payments.ts imports this module.
      const { paidAmount, settle } = await import("./payments");
      // A bill that owes nothing (only Rp0 rounds, or comped to Rp0) can take no payment, since the till
      // refuses one; it is paid in full, so closing settles it as its last payment would have: its orders
      // become paid and go to the POS (review 5589574096 of #536, CLAUDE.md: ESB once fully paid).
      if (Number(session.grand_total) - (await paidAmount(ctx, "table_session_id", session.id)) > 0) {
        throw new CounterError("invalid_state", "Bill meja ini belum lunas.", { reason: "unpaid" });
      }
      // Settling marks the bill paid, which only someone who may take payments can do: `table.manage` is
      // about the table, not the money (#556).
      if (!ctx.actor.permissions.has("payment.take")) {
        throw new CounterError("forbidden", "Menutup bill ini menandainya lunas. Minta kasir yang bisa menerima bayar.", { permission: "payment.take" });
      }
      await settle(ctx, { kind: "session", id: session.id });
      paid = true;
    }
  }
  await ctx.db
    .updateTable("table_sessions")
    .set({ status: paid ? "closed" : "cancelled", closed_by: ctx.actor.membershipId, closed_at: ctx.at })
    .where("id", "=", session.id)
    .execute();
  return getTableSession(ctx.db, ctx.device.storeId, session.id, ctx.now);
}

export async function getTableSession(db: Kysely<DB>, storeId: string, sessionId: string, now: Date = new Date()) {
  const session = await db
    .selectFrom("table_sessions as s")
    .innerJoin("dining_tables as t", "t.id", "s.table_id")
    .leftJoin("dining_tables as f", "f.id", "s.moved_from_table_id")
    .select([
      "s.id",
      "s.status",
      "s.guest_count",
      "s.opened_via",
      "s.opened_at",
      "s.closed_at",
      "s.subtotal",
      "s.discount_total",
      "s.charge_total",
      "s.grand_total",
      "t.id as table_id",
      "t.code as table_code",
      "f.code as moved_from_code",
    ])
    .where("s.id", "=", sessionId)
    .where("s.store_id", "=", storeId)
    .executeTakeFirst();
  if (!session) throw notFound("Bill meja");

  const [orderIds, payments] = await Promise.all([
    db.selectFrom("orders").select("id").where("table_session_id", "=", sessionId).orderBy("placed_at").execute(),
    db
      .selectFrom("payments as p")
      .innerJoin("merchant_payment_methods as m", "m.id", "p.merchant_payment_method_id")
      .select(["p.id", "m.payment_method_code as method", "p.amount", "p.amount_tendered", "p.change_amount", "p.reference_no", "p.status", "p.paid_at"])
      .where("p.table_session_id", "=", sessionId)
      .orderBy("p.created_at")
      .execute(),
  ]);
  const orders = await Promise.all(orderIds.map((row) => getOrder(db, storeId, row.id, now)));
  const paidTotal = payments.filter((p) => p.status === "paid").reduce((sum, p) => sum + Number(p.amount), 0);
  const grandTotal = Number(session.grand_total);
  return {
    id: session.id,
    status: session.status,
    table: { id: session.table_id, code: session.table_code },
    movedFromTableCode: session.moved_from_code,
    guestCount: session.guest_count,
    openedVia: session.opened_via,
    openedAt: session.opened_at,
    closedAt: session.closed_at,
    subtotal: Number(session.subtotal),
    discountTotal: Number(session.discount_total),
    chargeTotal: Number(session.charge_total),
    grandTotal,
    paidTotal,
    outstanding: Math.max(grandTotal - paidTotal, 0),
    orders,
    payments: payments.map((p) => ({
      id: p.id,
      method: p.method,
      amount: Number(p.amount),
      tendered: p.amount_tendered === null ? null : Number(p.amount_tendered),
      change: p.change_amount === null ? null : Number(p.change_amount),
      referenceNo: p.reference_no,
      status: p.status,
      paidAt: p.paid_at,
    })),
  };
}

export type TableSessionView = Awaited<ReturnType<typeof getTableSession>>;
