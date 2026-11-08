import { sql, type Kysely } from "kysely";
import type { DB } from "@/server/db/types";
import type { ReportFilter } from "./filters";
import { SOLD } from "./sales";
import { ordersWhere, storesFor, type ReportScope } from "./scope";

/**
 * Studio's PB1 report (#1100, ORD2-11): the tax each sold order stored, per store and per tax rule.
 * - It reads `order_charges` of type `tax` as the order was sold, so a rule edited later does not move
 *   an old figure (`repriceOrder` also reprices from the stored rule). Nothing is recomputed here.
 * - Orders are the sales report's (`SOLD`, `ordersWhere`): paid, not cancelled, expired or refunded,
 *   never a test order, in the viewer's merchant and stores, on store business dates.
 * - The tax basis after a voucher discount is not confirmed (the page and the CSV say so); each line
 *   carries the `base` the order's rule used (subtotal, after_discount, running_total).
 * - Money is integer rupiah. A line is one store, rule code, name, basis, rate and inclusive flag.
 */

export interface Pb1Line {
  storeId: string;
  storeName: string;
  code: string;
  name: string;
  base: string;
  /** Percent as stored on the orders ("10", "7.5"), null for a fixed amount. */
  rate: string | null;
  /** The tax is already inside the menu price (it did not raise the total). */
  isInclusive: boolean;
  orders: number;
  /** Sum of the amount each order's rule applied the rate to. */
  baseAmount: number;
  taxAmount: number;
}

export interface Pb1Report {
  lines: Pb1Line[];
  /** Orders that sold in the period, taxed or not. */
  soldOrders: number;
  /** Orders that sold and stored a tax line. */
  taxedOrders: number;
  baseAmount: number;
  taxAmount: number;
  /** Active tax rules the viewer's stores use now; zero means PB1 is not set up. */
  activeTaxRules: number;
}

const n = (value: unknown) => Number(value ?? 0);

/** A rate as Postgres numeric(6,3) prints it, without trailing zeros: "10.000" reads "10", "7.500" reads "7.5". */
export function pb1Rate(rate: string | null): string | null {
  if (rate === null) return null;
  return rate.includes(".") ? rate.replace(/0+$/, "").replace(/\.$/, "") : rate;
}

export async function pb1Report(db: Kysely<DB>, scope: ReportScope, filter: ReportFilter): Promise<Pb1Report> {
  const where = ordersWhere(scope, filter);
  const stores = storesFor(scope, filter.storeId);
  const [lines, totals, rules] = await Promise.all([
    sql<{ store_id: string; store_name: string; code: string; name: string; base: string; rate: string | null; is_inclusive: boolean; orders: number; base_amount: string; tax_amount: string }>`
      SELECT s.id AS store_id, s.name AS store_name, oc.code, oc.name, oc.base, oc.rate::text AS rate, oc.is_inclusive,
             count(DISTINCT o.id)::int AS orders, sum(oc.base_amount) AS base_amount, sum(oc.amount) AS tax_amount
        FROM orders o
        JOIN stores s ON s.id = o.store_id AND s.merchant_id = o.merchant_id
        JOIN order_charges oc ON oc.order_id = o.id AND oc.type = 'tax'
       WHERE ${where} AND ${SOLD}
       GROUP BY s.id, s.name, oc.code, oc.name, oc.base, oc.rate, oc.is_inclusive
       ORDER BY s.name, s.id, oc.code, oc.rate NULLS LAST, oc.base`.execute(db),
    sql<{ sold: number; taxed: number }>`
      SELECT count(*)::int AS sold,
             count(*) FILTER (WHERE EXISTS (SELECT 1 FROM order_charges oc WHERE oc.order_id = o.id AND oc.type = 'tax'))::int AS taxed
        FROM orders o WHERE ${where} AND ${SOLD}`.execute(db),
    // A rule with no store is the merchant's; a store's own row belongs to that store only.
    sql<{ count: number }>`
      SELECT count(*)::int AS count FROM charge_rules cr
       WHERE cr.merchant_id = ${scope.merchantId}::uuid AND cr.type = 'tax' AND cr.is_active AND cr.archived_at IS NULL
         AND ${stores === null ? sql`true` : stores.length ? sql`(cr.store_id IS NULL OR cr.store_id = ANY(${[...stores]}::uuid[]))` : sql`false`}`.execute(db),
  ]);
  const result: Pb1Line[] = lines.rows.map((r) => ({
    storeId: r.store_id,
    storeName: r.store_name,
    code: r.code,
    name: r.name,
    base: r.base,
    rate: pb1Rate(r.rate),
    isInclusive: r.is_inclusive,
    orders: r.orders,
    baseAmount: n(r.base_amount),
    taxAmount: n(r.tax_amount),
  }));
  return {
    lines: result,
    soldOrders: n(totals.rows[0]?.sold),
    taxedOrders: n(totals.rows[0]?.taxed),
    baseAmount: result.reduce((sum, l) => sum + l.baseAmount, 0),
    taxAmount: result.reduce((sum, l) => sum + l.taxAmount, 0),
    activeTaxRules: n(rules.rows[0]?.count),
  };
}
