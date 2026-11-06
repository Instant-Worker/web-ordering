import { sql, type Kysely, type RawBuilder, type SqlBool } from "kysely";
import { getOrder } from "@/server/counter/orders";
import type { DB } from "@/server/db/types";
import { isUuid } from "@/server/menu/validation";
import { containsPattern, type OrderFilter } from "./filters";
import { AWAITING_PAYMENT, SOLD } from "./sales";
import { ordersWhere, storesFor, type ReportScope } from "./scope";

/** Studio's order list: every order of the viewer's stores, filtered, newest first. Read-only. */

export const ORDER_PAGE_SIZE = 25;
const EXPORT_BATCH = 500;

export interface OrderRow {
  id: string;
  orderNo: string;
  queueNumber: string | null;
  /** The pager number the guest typed at checkout, or staff set (ADR-098). */
  buzzerNumber: number | null;
  storeName: string;
  businessDate: string;
  /** Store-local time the order was placed, "YYYY-MM-DD HH:MM". */
  placedLocal: string;
  placedAt: Date;
  channel: string;
  source: string;
  status: string;
  paymentStatus: string;
  /** Methods of the paid payments, e.g. "QRIS" or "Tunai, QRIS"; null when nothing is paid. */
  paymentMethods: string | null;
  tableCode: string | null;
  customerName: string | null;
  subtotal: number;
  discountTotal: number;
  /** Each discount on the order as staff read it: a cashier's discount by its reason, a promo or voucher by its name. Null without one. */
  discountNotes: string | null;
  chargeTotal: number;
  roundingAmount: number;
  grandTotal: number;
}

/** Paid payments of an order: its own, or its table session's when the guests paid one bill. */
const PAID_PAYMENTS = sql`
  FROM payments p
  JOIN merchant_payment_methods mpm ON mpm.id = p.merchant_payment_method_id
  JOIN payment_methods pm ON pm.code = mpm.payment_method_code
  WHERE p.status = 'paid'
    AND (p.order_id = o.id OR (o.table_session_id IS NOT NULL AND p.table_session_id = o.table_session_id))`;

/**
 * "Diskon kasir: Teman owner", or the promo's name; a cashier's discount without a reason says so. A
 * member voucher given twice says "(Voucher terpakai ganda)" (#145, ADR-062).
 * A per-line promo has one row per line, so the notes are distinct: the amounts are in Diskon.
 */
const DISCOUNT_NOTE = sql`CASE WHEN d.applied_by IS NOT NULL AND d.promotion_id IS NULL
  THEN d.name || ': ' || coalesce(nullif(btrim(d.reason), ''), 'tanpa alasan')
  WHEN d.double_used_at IS NOT NULL THEN d.name || ' (Voucher terpakai ganda)'
  ELSE d.name END`;

function orderListWhere(scope: ReportScope, filter: OrderFilter): RawBuilder<SqlBool> {
  const parts: RawBuilder<unknown>[] = [ordersWhere(scope, filter)];
  if (filter.status) parts.push(sql`o.status = ${filter.status}`);
  if (filter.paymentStatus) parts.push(sql`o.payment_status = ${filter.paymentStatus}`);
  if (filter.paymentMethod) parts.push(sql`EXISTS (SELECT 1 ${PAID_PAYMENTS} AND pm.code = ${filter.paymentMethod})`);
  // "No. pesanan atau buzzer": digits also find the open or finished order that carries that buzzer number.
  if (filter.q) {
    const byBuzzer = /^\d{1,4}$/.test(filter.q) ? sql` OR o.buzzer_number = ${Number(filter.q)}` : sql``;
    parts.push(sql`(o.order_no ILIKE ${containsPattern(filter.q)} ESCAPE '\\'${byBuzzer})`);
  }
  return sql<SqlBool>`(${sql.join(parts, sql` AND `)})`;
}

function orderRows(db: Kysely<DB>, scope: ReportScope, filter: OrderFilter) {
  return db
    .selectFrom("orders as o")
    .innerJoin("stores as s", (join) => join.onRef("s.id", "=", "o.store_id").onRef("s.merchant_id", "=", "o.merchant_id"))
    .leftJoin("dining_tables as t", "t.id", "o.table_id")
    .select([
      "o.id",
      "o.order_no",
      "o.queue_number",
      "o.buzzer_number",
      "s.name as store_name",
      sql<string>`o.business_date::text`.as("business_date"),
      sql<string>`to_char(o.placed_at AT TIME ZONE s.timezone, 'YYYY-MM-DD HH24:MI')`.as("placed_local"),
      "o.placed_at",
      "o.channel",
      "o.source",
      "o.status",
      "o.payment_status",
      sql<string | null>`(SELECT string_agg(DISTINCT pm.display_name, ', ') ${PAID_PAYMENTS})`.as("payment_methods"),
      "t.code as table_code",
      "o.customer_name",
      "o.subtotal",
      "o.discount_total",
      sql<string | null>`(SELECT string_agg(DISTINCT ${DISCOUNT_NOTE}, '; ' ORDER BY ${DISCOUNT_NOTE}) FROM order_discounts d WHERE d.order_id = o.id)`.as("discount_notes"),
      "o.charge_total",
      "o.rounding_amount",
      "o.grand_total",
    ])
    .where(orderListWhere(scope, filter));
}

type RawRow = Awaited<ReturnType<ReturnType<typeof orderRows>["execute"]>>[number];

function toOrderRow(row: RawRow): OrderRow {
  return {
    id: row.id,
    orderNo: row.order_no,
    queueNumber: row.queue_number,
    buzzerNumber: row.buzzer_number,
    storeName: row.store_name,
    businessDate: row.business_date,
    placedLocal: row.placed_local,
    placedAt: new Date(row.placed_at),
    channel: row.channel,
    source: row.source,
    status: row.status,
    paymentStatus: row.payment_status,
    paymentMethods: row.payment_methods,
    tableCode: row.table_code,
    customerName: row.customer_name,
    subtotal: Number(row.subtotal),
    discountTotal: Number(row.discount_total),
    discountNotes: row.discount_notes,
    chargeTotal: Number(row.charge_total),
    roundingAmount: Number(row.rounding_amount),
    grandTotal: Number(row.grand_total),
  };
}

export async function listStudioOrders(
  db: Kysely<DB>,
  scope: ReportScope,
  filter: OrderFilter,
  page = 1,
  pageSize = ORDER_PAGE_SIZE,
): Promise<{ items: OrderRow[]; total: number; soldCount: number; soldAmount: number; awaitingAmount: number; awaitingCount: number; page: number; pageSize: number }> {
  const [rows, count] = await Promise.all([
    orderRows(db, scope, filter)
      .orderBy("o.placed_at", "desc")
      .orderBy("o.id", "desc")
      .limit(pageSize)
      .offset((page - 1) * pageSize)
      .execute(),
    db
      .selectFrom("orders as o")
      // The heading says what the listed orders sold: the Laporan's "penjualan bersih" (`SOLD`, PM
      // decision #372), so the two read the same for the same filter. Only paid orders sold; a cancelled
      // one keeps its totals (ADR-057) on its row but sold nothing. What is still to be paid, online or
      // at the counter (`AWAITING_PAYMENT`), is summed apart; an expired order is in neither.
      .select([
        sql<number>`count(*)::int`.as("n"),
        sql<number>`(count(*) FILTER (WHERE ${SOLD}))::int`.as("sold_n"),
        sql<string>`coalesce(sum(o.grand_total) FILTER (WHERE ${SOLD}), 0)`.as("sold"),
        sql<string>`coalesce(sum(o.grand_total) FILTER (WHERE ${AWAITING_PAYMENT}), 0)`.as("awaiting"),
        sql<number>`(count(*) FILTER (WHERE ${AWAITING_PAYMENT}))::int`.as("awaiting_n"),
      ])
      .where(orderListWhere(scope, filter))
      .executeTakeFirstOrThrow(),
  ]);
  return {
    items: rows.map(toOrderRow),
    total: count.n,
    soldCount: count.sold_n,
    soldAmount: Number(count.sold),
    awaitingAmount: Number(count.awaiting),
    awaitingCount: count.awaiting_n,
    page,
    pageSize,
  };
}

/** Every matching order for the CSV export, read in batches so a long range is never loaded at once. */
export async function* exportStudioOrders(db: Kysely<DB>, scope: ReportScope, filter: OrderFilter): AsyncGenerator<OrderRow> {
  let after: { placedAt: Date; id: string } | null = null;
  for (;;) {
    let query = orderRows(db, scope, filter);
    if (after) {
      const { placedAt, id } = after;
      query = query.where(sql<SqlBool>`(o.placed_at, o.id) < (${placedAt}::timestamptz, ${id}::uuid)`);
    }
    const rows = await query.orderBy("o.placed_at", "desc").orderBy("o.id", "desc").limit(EXPORT_BATCH).execute();
    for (const row of rows) yield toOrderRow(row);
    if (rows.length < EXPORT_BATCH) return;
    const last = rows[rows.length - 1];
    after = { placedAt: new Date(last.placed_at), id: last.id };
  }
}

/**
 * One order with its items and customizations, charges, discounts, payments and status history, or
 * null when it is not an order of the merchant at one of the viewer's stores.
 */
export async function getStudioOrder(db: Kysely<DB>, scope: ReportScope, orderId: string) {
  if (!isUuid(orderId)) return null;
  const stores = storesFor(scope, null);
  if (stores && stores.length === 0) return null;
  let query = db
    .selectFrom("orders as o")
    .innerJoin("stores as s", (join) => join.onRef("s.id", "=", "o.store_id").onRef("s.merchant_id", "=", "o.merchant_id"))
    .select(["o.store_id", "s.name as store_name", "s.timezone"])
    .where("o.id", "=", orderId)
    .where("o.merchant_id", "=", scope.merchantId);
  if (stores) query = query.where("o.store_id", "in", [...stores]);
  const found = await query.executeTakeFirst();
  if (!found) return null;

  const [order, history, methods, doubleUsed, afterKitchen, numberEvents] = await Promise.all([
    getOrder(db, found.store_id, orderId),
    db
      .selectFrom("order_status_history as h")
      .leftJoin("memberships as m", (join) =>
        join.on("h.actor_type", "=", "staff").on(sql`m.id::text`, "=", sql.ref("h.actor_id")).on("m.merchant_id", "=", scope.merchantId),
      )
      .leftJoin("users as u", "u.id", "m.user_id")
      .select(["h.id", "h.from_status", "h.to_status", "h.actor_type", "h.note", "h.created_at", "u.full_name as actor_name"])
      .where("h.order_id", "=", orderId)
      .orderBy("h.created_at")
      .orderBy("h.id")
      .execute(),
    db.selectFrom("payment_methods").select(["code", "display_name"]).execute(),
    // A member voucher whose discount was given twice (#145, ADR-062).
    db.selectFrom("order_discounts").select("id").where("order_id", "=", orderId).where("double_used_at", "is not", null).execute(),
    // Lines voided once the kitchen had them (#299, #301). The gate's stored answer also covers a void
    // past the 2-minute window with no ticket, so `in_kitchen` tells "Setelah ke dapur" (a ticket
    // printed, or the item or its order moved on before the void) from "Lewat 2 menit" (review of #305).
    db
      .selectFrom("order_item_voids as v")
      .innerJoin("order_items as oi", "oi.id", "v.order_item_id")
      .select([
        "v.order_item_id",
        sql<boolean>`(coalesce(oi.kitchen_printed_at <= v.created_at, false)
          OR coalesce(least(oi.preparing_at, oi.ready_at, oi.served_at) <= v.created_at, false)
          OR EXISTS (SELECT 1 FROM order_status_history h
                     WHERE h.order_id = v.order_id AND h.to_status IN ('preparing','ready','completed') AND h.created_at <= v.created_at))`.as("in_kitchen"),
      ])
      .where("v.order_id", "=", orderId)
      .where("v.merchant_id", "=", scope.merchantId)
      .where("v.store_id", "=", found.store_id)
      .where("v.after_kitchen", "=", true)
      .execute(),

    // Number events: who attached/replaced a phone number on this order at the till (#623).
    db
      .selectFrom("counter_customer_number_events as cne")
      .innerJoin("memberships as m", "m.id", "cne.membership_id")
      .innerJoin("users as u", "u.id", "m.user_id")
      .innerJoin("ordering_devices as d", "d.id", "cne.device_id")
      .select([
        "cne.seq",
        "cne.source",
        "cne.phone_masked",
        "cne.previous_phone_masked",
        "u.full_name as actor_name",
        "d.code as device_code",
        "cne.created_at",
      ])
      .where("cne.order_id", "=", orderId)
      .where("cne.merchant_id", "=", scope.merchantId)
      .orderBy("cne.created_at")
      .orderBy("cne.seq")
      .execute(),
  ]);
  const doubleUsedIds = new Set(doubleUsed.map((d) => d.id));
  const methodName = new Map(methods.map((m) => [m.code, m.display_name]));
  return {
    ...order,
    discounts: order.discounts.map((d) => ({ ...d, doubleUsed: doubleUsedIds.has(d.id) })),
    storeId: found.store_id,
    storeName: found.store_name,
    timezone: found.timezone,
    payments: order.payments.map((p) => ({ ...p, methodName: methodName.get(p.method) ?? p.method })),
    refunds: order.refunds.map((r) => ({ ...r, methodName: methodName.get(r.method) ?? r.method })),
    /** Voided once the kitchen had it: its ticket printed, or it or its order moved on ("Setelah ke dapur"). */
    voidedAfterKitchen: [...new Set(afterKitchen.filter((v) => v.in_kitchen).map((v) => v.order_item_id))],
    /** Voided past the 2-minute window although the kitchen never showed it had it ("Lewat 2 menit"). */
    voidedAfterWindow: [...new Set(afterKitchen.filter((v) => !v.in_kitchen).map((v) => v.order_item_id))],
    numberEvents: numberEvents.map((e) => ({
      seq: String(e.seq),
      source: e.source,
      phoneMasked: e.phone_masked,
      previousPhoneMasked: e.previous_phone_masked,
      actorName: e.actor_name,
      deviceCode: e.device_code,
      at: new Date(e.created_at),
    })),
    history: history.map((h) => ({
      id: String(h.id),
      fromStatus: h.from_status,
      toStatus: h.to_status,
      actorType: h.actor_type,
      actorName: h.actor_name,
      note: h.note,
      at: new Date(h.created_at),
    })),
  };
}

export type StudioOrder = NonNullable<Awaited<ReturnType<typeof getStudioOrder>>>;

/** Payment methods the merchant has set up, for the filter. */
export async function listMerchantPaymentMethods(db: Kysely<DB>, merchantId: string) {
  return db
    .selectFrom("merchant_payment_methods as mpm")
    .innerJoin("payment_methods as pm", "pm.code", "mpm.payment_method_code")
    .select(["pm.code", "pm.display_name as name"])
    .where("mpm.merchant_id", "=", merchantId)
    .orderBy("pm.display_name")
    .execute();
}
