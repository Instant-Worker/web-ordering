import { sql, type Kysely } from "kysely";
import type { DB } from "@/server/db/types";
import { addDays, type ReportFilter } from "./filters";
import { ordersWhere, type ReportScope } from "./scope";

/**
 * Studio's sales report ("Laporan").
 * - Sales are the orders of the business dates in range that sold (`SOLD`, PM decision #372): paid,
 *   not cancelled, expired or refunded, and never a test order. An order still to be paid at the counter
 *   is not a sale yet. A partial refund comes from a void or discount after payment, which reprices the
 *   order first, so its grand total is already net of it and nothing is subtracted again. The order
 *   list's "Rp X terjual" reads the same condition, so the two show one number for one filter.
 * - gross sales = sum of subtotals, then discounts, tax and charges, rounding, and net sales = sum of
 *   grand totals;
 * - the money side counts what Counter's day close counts (`close_business_day`, ADR-014), so one store
 *   and one day's payments and refunds match the closed report: payments with status `paid` of the
 *   orders that reached the till and were not cancelled (`COUNTED`), plus a table session's payments on
 *   the business date of the session's first order at each store, counted per store;
 * - refunds on the date of the drawer that gave them (0071): a cash refund by its shift's business
 *   date, one no drawer gave (EDC, QRIS) with its payment;
 * - dish sales from items that were not voided, each with its customization lines.
 */

export const NOT_COUNTED = ["pending_payment", "expired", "cancelled"] as const;
/**
 * The condition on `orders o` the day close counts by (`close_business_day`): every order that reached
 * the till and was not cancelled, paid or not. The report's payments, the P&L and the food cost read it.
 * Sales figures read `SOLD`; the two differ by orders not paid yet and orders marked `refunded`
 * (DECISIONS.md, ADR-014 amendment of #372).
 */
export const COUNTED = sql<boolean>`o.status NOT IN ('pending_payment', 'expired', 'cancelled')`;

/** Payment statuses of an order whose money was taken and that keeps at least part of it. */
export const PAID_PAYMENT = ["paid", "paid_by_partner", "partially_refunded"] as const;
/** Order statuses that sold nothing: never paid for, or undone. */
export const NOT_SOLD = ["pending_payment", "expired", "cancelled", "refunded"] as const;
const list = (values: readonly string[]) => sql.join(values.map((value) => sql.lit(value)));

/**
 * The condition on `orders o` for an order that sold (PM decision #372): paid, and not cancelled,
 * expired or refunded. Test orders are already out through `ordersWhere`. Laporan's sales, the order
 * list's "Rp X terjual" and Studio home's performance card all read it, so they show one number.
 */
export const SOLD = sql<boolean>`(o.status NOT IN (${list(NOT_SOLD)}) AND o.payment_status IN (${list(PAID_PAYMENT)}))`;

/**
 * The condition on `orders o` for an order still to be paid (#372): an online order waiting for its
 * payment, or an open order not paid at the counter yet (`pay_at_counter`, a table's `on_bill`). An
 * expired, cancelled or refunded order is in neither this nor `SOLD`. An Rp0 order has nothing to pay
 * (`nothingDue` in lib/ordering/nothing-due.ts, which this mirrors in SQL), so it is never "belum
 * dibayar" (#534).
 */
export const AWAITING_PAYMENT = sql<boolean>`(o.status NOT IN (${list(NOT_SOLD.filter((status) => status !== "pending_payment"))}) AND o.payment_status NOT IN (${list([...PAID_PAYMENT, "refunded"])}) AND o.grand_total > 0)`;
/** Statuses of an order that never reached the till: waiting for, or past, an online payment. */
export const NOT_AT_TILL = NOT_COUNTED.filter((status) => status !== "cancelled");
/**
 * The condition on `orders o` for an order the till handled, cancelled ones included: what was voided
 * or cancelled at the counter still happened (the daily summary's voids).
 */
export const REACHED_TILL = sql<boolean>`o.status NOT IN (${sql.join(NOT_AT_TILL.map((status) => sql.lit(status)))})`;

export interface SalesReport {
  summary: {
    orders: number;
    cancelledOrders: number;
    /** Orders still to be paid (`AWAITING_PAYMENT`), as the order list's "masih menunggu pembayaran" counts them. */
    unpaidOrders: number;
    guests: number;
    gross: number;
    discounts: number;
    charges: number;
    rounding: number;
    net: number;
    averageOrder: number;
    paid: number;
    refunds: number;
    /** Pesanan yang digratiskan ke Rp0 (selesai, dibayar, bukan uji) dan nilai menunya sebelum diskon. */
    compedOrders: number;
    compedMenuValue: number;
  };
  daily: { date: string; orders: number; net: number }[];
  /** Hour of day at the store, 0-23, every hour present. */
  hours: { hour: number; orders: number; net: number }[];
  /**
   * Every store with a counted order, highest net sales first. Each row adds up as the summary does,
   * `gross - discounts + charges + rounding = net`; `averageOrder` is integer rupiah, rounded.
   */
  stores: { storeId: string; name: string; orders: number; gross: number; discounts: number; charges: number; rounding: number; net: number; averageOrder: number }[];
  channels: { channel: string; orders: number; net: number }[];
  payments: { method: string; name: string; count: number; amount: number; refunded: number }[];
  dishes: { dishId: string; name: string; qty: number; amount: number }[];
}

const n = (value: unknown) => Number(value ?? 0);

export async function salesReport(db: Kysely<DB>, scope: ReportScope, filter: ReportFilter): Promise<SalesReport> {
  const where = ordersWhere(scope, filter);
  const [summary, daily, hours, stores, channels, payments, dishes] = await Promise.all([
    sql<{ orders: number; cancelled: number; unpaid: number; guests: string; gross: string; discounts: string; charges: string; rounding: string; net: string; compedorders: number; compedmenuvalue: string }>`
      SELECT count(*) FILTER (WHERE ${SOLD})::int AS orders,
             count(*) FILTER (WHERE o.status = 'cancelled')::int AS cancelled,
             count(*) FILTER (WHERE ${AWAITING_PAYMENT})::int AS unpaid,
             coalesce(sum(o.guest_count) FILTER (WHERE ${SOLD}), 0) AS guests,
             coalesce(sum(o.subtotal) FILTER (WHERE ${SOLD}), 0) AS gross,
             coalesce(sum(o.discount_total) FILTER (WHERE ${SOLD}), 0) AS discounts,
             coalesce(sum(o.charge_total) FILTER (WHERE ${SOLD}), 0) AS charges,
             coalesce(sum(o.rounding_amount) FILTER (WHERE ${SOLD}), 0) AS rounding,
             coalesce(sum(o.grand_total) FILTER (WHERE ${SOLD}), 0) AS net,
             count(*) FILTER (WHERE (o.status NOT IN ('pending_payment', 'expired', 'cancelled', 'refunded') AND o.payment_status IN ('paid', 'paid_by_partner', 'partially_refunded')) AND o.grand_total = 0 AND o.is_test = false)::int AS compedorders,
             coalesce(sum(o.subtotal) FILTER (WHERE (o.status NOT IN ('pending_payment', 'expired', 'cancelled', 'refunded') AND o.payment_status IN ('paid', 'paid_by_partner', 'partially_refunded')) AND o.grand_total = 0 AND o.is_test = false), 0) AS compedmenuvalue
        FROM orders o WHERE ${where}`.execute(db),
    sql<{ date: string; orders: number; net: string }>`
      SELECT o.business_date::text AS date, count(*)::int AS orders, sum(o.grand_total) AS net
        FROM orders o WHERE ${where} AND ${SOLD}
       GROUP BY o.business_date`.execute(db),
    sql<{ hour: number; orders: number; net: string }>`
      SELECT extract(hour FROM o.placed_at AT TIME ZONE s.timezone)::int AS hour, count(*)::int AS orders, sum(o.grand_total) AS net
        FROM orders o JOIN stores s ON s.id = o.store_id AND s.merchant_id = o.merchant_id
       WHERE ${where} AND ${SOLD}
       GROUP BY 1`.execute(db),
    sql<{ store_id: string; name: string; orders: number; gross: string; discounts: string; charges: string; rounding: string; net: string }>`
      SELECT s.id AS store_id, s.name, count(*)::int AS orders, sum(o.subtotal) AS gross, sum(o.discount_total) AS discounts,
             sum(o.charge_total) AS charges, sum(o.rounding_amount) AS rounding, sum(o.grand_total) AS net
        FROM orders o JOIN stores s ON s.id = o.store_id AND s.merchant_id = o.merchant_id
       WHERE ${where} AND ${SOLD}
       GROUP BY s.id, s.name
       ORDER BY net DESC, s.name`.execute(db),
    sql<{ channel: string; orders: number; net: string }>`
      SELECT o.channel, count(*)::int AS orders, sum(o.grand_total) AS net
        FROM orders o WHERE ${where} AND ${SOLD}
       GROUP BY o.channel
       ORDER BY net DESC, o.channel`.execute(db),
    sql<{ method: string; name: string; count: number; amount: string; refunded: string }>`
      -- The money side reads the till's rule (COUNTED), as the day close does, so payments and refunds
      -- still match it; the sales above read SOLD.
      WITH counted AS (SELECT o.id, o.store_id FROM orders o WHERE ${where} AND ${COUNTED}),
      -- Per store, as the day close does: a table session's payments belong to the business date of
      -- the session's first order at that store.
      sessions AS (
        SELECT o.store_id, o.table_session_id AS id FROM orders o
         WHERE ${ordersWhere(scope, filter, { dates: false })} AND o.table_session_id IS NOT NULL
         GROUP BY o.store_id, o.table_session_id
        HAVING min(o.business_date) BETWEEN ${filter.from}::date AND ${filter.to}::date),
      -- One row per store and payment, so all stores together add up to the stores one by one.
      paid AS (
        SELECT x.store_id, p.id, p.amount, p.merchant_payment_method_id
          FROM (SELECT c.store_id, pp.id AS payment_id FROM counted c JOIN payments pp ON pp.order_id = c.id
                UNION
                SELECT s.store_id, pp.id FROM sessions s JOIN payments pp ON pp.table_session_id = s.id) x
          JOIN payments p ON p.id = x.payment_id
         WHERE p.status = 'paid'),
      -- The range's refunds, as the day close reads them (0071, review 5566191809): one no drawer gave
      -- (EDC, QRIS) on a payment of the range; a cash refund by the business date of the shift whose
      -- drawer gave it, on a counted payment of that shift's store, whatever day took the payment.
      given AS (
        SELECT r.amount, p.merchant_payment_method_id
          FROM paid p JOIN refunds r ON r.payment_id = p.id
         WHERE r.status = 'succeeded' AND r.shift_id IS NULL
        UNION ALL
        SELECT r.amount, p.merchant_payment_method_id
          FROM refunds r
          JOIN cashier_shifts cs ON cs.id = r.shift_id
          JOIN payments p ON p.id = r.payment_id
         WHERE r.status = 'succeeded' AND p.status = 'paid'
           AND cs.business_date BETWEEN ${filter.from}::date AND ${filter.to}::date
           AND (EXISTS (SELECT 1 FROM orders o WHERE o.id = p.order_id AND o.store_id = cs.store_id
                         AND ${ordersWhere(scope, filter, { dates: false })} AND ${COUNTED})
                OR EXISTS (SELECT 1 FROM orders o WHERE o.table_session_id = p.table_session_id AND o.store_id = cs.store_id
                            AND ${ordersWhere(scope, filter, { dates: false })}))),
      -- The payment is the merchant's through its order, as in the day close; the method row is not re-checked.
      taken AS (
        SELECT pm.code, pm.display_name, count(*)::int AS count, sum(p.amount) AS amount
          FROM paid p
          JOIN merchant_payment_methods mpm ON mpm.id = p.merchant_payment_method_id
          JOIN payment_methods pm ON pm.code = mpm.payment_method_code
         GROUP BY pm.code, pm.display_name),
      returned AS (
        SELECT pm.code, pm.display_name, sum(g.amount) AS amount
          FROM given g
          JOIN merchant_payment_methods mpm ON mpm.id = g.merchant_payment_method_id
          JOIN payment_methods pm ON pm.code = mpm.payment_method_code
         GROUP BY pm.code, pm.display_name)
      SELECT coalesce(t.code, x.code) AS method, coalesce(t.display_name, x.display_name) AS name,
             coalesce(t.count, 0)::int AS count, coalesce(t.amount, 0) AS amount, coalesce(x.amount, 0) AS refunded
        FROM taken t FULL JOIN returned x ON x.code = t.code
       ORDER BY amount DESC, name`.execute(db),
    sql<{ dish_id: string; name: string; qty: string; amount: string }>`
      WITH RECURSIVE counted AS (SELECT o.id FROM orders o WHERE ${where} AND ${SOLD}),
      tree AS (
        SELECT oi.id, oi.id AS root_id, oi.voided_at, oi.line_total
          FROM order_items oi WHERE oi.order_id IN (SELECT id FROM counted) AND oi.depth = 0
        UNION ALL
        SELECT c.id, t.root_id, coalesce(c.voided_at, t.voided_at), c.line_total
          FROM order_items c JOIN tree t ON c.parent_order_item_id = t.id),
      lines AS (SELECT root_id, sum(line_total) FILTER (WHERE voided_at IS NULL) AS amount FROM tree GROUP BY root_id)
      SELECT oi.dish_id, min(oi.name_snapshot) AS name, sum(oi.qty) AS qty, sum(l.amount) AS amount
        FROM order_items oi JOIN lines l ON l.root_id = oi.id
       WHERE oi.voided_at IS NULL
       GROUP BY oi.dish_id
       ORDER BY amount DESC, name`.execute(db),
  ]);

  const total = summary.rows[0];
  const byDate = new Map(daily.rows.map((r) => [r.date, r]));
  const days: SalesReport["daily"] = [];
  for (let date = filter.from; date <= filter.to; date = addDays(date, 1)) {
    const row = byDate.get(date);
    days.push({ date, orders: row?.orders ?? 0, net: n(row?.net) });
  }
  const byHour = new Map(hours.rows.map((r) => [r.hour, r]));
  const paid = payments.rows.reduce((sum, p) => sum + n(p.amount), 0);

  return {
    summary: {
      orders: total.orders,
      cancelledOrders: total.cancelled,
      unpaidOrders: total.unpaid,
      guests: n(total.guests),
      gross: n(total.gross),
      discounts: n(total.discounts),
      charges: n(total.charges),
      rounding: n(total.rounding),
      net: n(total.net),
      averageOrder: total.orders ? Math.round(n(total.net) / total.orders) : 0,
      paid,
      refunds: payments.rows.reduce((sum, p) => sum + n(p.refunded), 0),
      compedOrders: n(total.compedorders),
      compedMenuValue: n(total.compedmenuvalue),
    },
    daily: days,
    hours: Array.from({ length: 24 }, (_, hour) => ({ hour, orders: byHour.get(hour)?.orders ?? 0, net: n(byHour.get(hour)?.net) })),
    stores: stores.rows.map((r) => ({
      storeId: r.store_id,
      name: r.name,
      orders: r.orders,
      gross: n(r.gross),
      discounts: n(r.discounts),
      charges: n(r.charges),
      rounding: n(r.rounding),
      net: n(r.net),
      averageOrder: r.orders ? Math.round(n(r.net) / r.orders) : 0,
    })),
    channels: channels.rows.map((r) => ({ channel: r.channel, orders: r.orders, net: n(r.net) })),
    payments: payments.rows.map((r) => ({ method: r.method, name: r.name, count: r.count, amount: n(r.amount), refunded: n(r.refunded) })),
    dishes: dishes.rows.map((r) => ({ dishId: r.dish_id, name: r.name, qty: n(r.qty), amount: n(r.amount) })),
  };
}
