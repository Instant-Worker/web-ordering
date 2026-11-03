import { sql, type SqlBool } from "kysely";
import { toInt, type CrmConn } from "./db";
import { readSavedProgram } from "./program";
import type { StoreScope } from "./scope";
import { notTestCustomer } from "./test-customers";
import { monthStart } from "./time";

/**
 * The four numbers of Ringkasan (#400 unit 9, spec §6): this month so far against the same days of
 * last month, so the 19th of October is compared with 1-19 September, not with all of September.
 */
export interface MonthPeriods {
  current: { from: Date; to: Date };
  previous: { from: Date; to: Date };
}

export function comparablePeriods(now: Date): MonthPeriods {
  const from = monthStart(now);
  const previousFrom = monthStart(now, 1);
  const previousTo = new Date(Math.min(previousFrom.getTime() + (now.getTime() - from.getTime()), from.getTime()));
  return { current: { from, to: now }, previous: { from: previousFrom, to: previousTo } };
}

export interface MonthFigures {
  newMembers: number;
  /** Customers with a counted order in the period. */
  buyers: number;
  /** Of those, the ones who had ordered before, or ordered twice in the period. */
  returning: number;
  memberRevenue: number;
  /** Points not yet used at the end of the period, in rupiah; null without a saved programme. */
  pointsValue: number | null;
}

export interface MonthNumbers {
  periods: MonthPeriods;
  current: MonthFigures;
  previous: MonthFigures;
}

async function figures(db: CrmConn, merchantId: string, from: Date, to: Date, scope: StoreScope, pointValue: number | null): Promise<MonthFigures> {
  const stores = scope ? [...scope] : null;
  // A test customer is in none of these numbers (ADR-079); their orders count as a guest's who gave no number.
  const real = (column: string) => notTestCustomer(merchantId, column);
  const memberInScope = (column: string) =>
    stores
      ? sql<SqlBool>`${real(column)} AND EXISTS (SELECT 1 FROM crm_orders so WHERE so.merchant_id = ${merchantId} AND so.customer_id = ${sql.ref(column)} AND so.store_id = ANY(${stores}::uuid[]))`
      : real(column);
  const storeInScope = stores ? sql<SqlBool>`o.store_id = ANY(${stores}::uuid[])` : sql<SqlBool>`true`;
  const [members, visits, revenue, points] = await Promise.all([
    db
      .selectFrom("crm_customers")
      .select(sql<string>`count(*)`.as("n"))
      .where("merchant_id", "=", merchantId)
      .where("status", "=", "active")
      .where("created_at", ">=", from)
      .where("created_at", "<", to)
      .where(memberInScope("crm_customers.id"))
      .executeTakeFirstOrThrow(),
    sql<{ buyers: string; returning: string }>`
      WITH per AS (
        SELECT o.customer_id, count(DISTINCT coalesce(o.bill_ref, o.id)) AS n, min(o.ordered_at) AS first_in
          FROM crm_orders o
         WHERE o.merchant_id = ${merchantId} AND o.customer_id IS NOT NULL AND o.counted_spend > 0
           AND o.ordered_at >= ${from} AND o.ordered_at < ${to} AND ${storeInScope}
         GROUP BY o.customer_id
      )
      SELECT count(*)::text AS buyers,
             count(*) FILTER (WHERE per.n >= 2 OR c.first_order_at < per.first_in)::text AS returning
        FROM per
        JOIN crm_customers c ON c.id = per.customer_id AND c.merchant_id = ${merchantId} AND c.status = 'active' AND NOT c.is_test`.execute(db),
    sql<{ revenue: string }>`
      SELECT coalesce(sum(o.counted_spend), 0)::text AS revenue
        FROM crm_orders o
       WHERE o.merchant_id = ${merchantId} AND o.customer_id IS NOT NULL AND ${real("o.customer_id")}
         AND o.ordered_at >= ${from} AND o.ordered_at < ${to} AND ${storeInScope}`.execute(db),
    pointValue === null
      ? null
      : sql<{ balance: string; since: string }>`
          SELECT (SELECT coalesce(sum(c.points_balance), 0) FROM crm_customers c
                   WHERE c.merchant_id = ${merchantId} AND c.status = 'active' AND ${memberInScope("c.id")})::text AS balance,
                 (SELECT coalesce(sum(t.points), 0) FROM crm_point_transactions t
                    JOIN crm_customers c ON c.id = t.customer_id AND c.merchant_id = ${merchantId} AND c.status = 'active'
                   WHERE t.merchant_id = ${merchantId} AND t.status = 'posted'
                     AND coalesce(t.posted_at, t.created_at) >= ${to} AND ${memberInScope("c.id")})::text AS since`.execute(db),
  ]);
  return {
    newMembers: toInt(members.n),
    buyers: toInt(visits.rows[0]?.buyers),
    returning: toInt(visits.rows[0]?.returning),
    memberRevenue: toInt(revenue.rows[0]?.revenue),
    // Today's balance less what was posted after the period ended: the balance at its end.
    pointsValue: points && pointValue !== null ? Math.max(0, toInt(points.rows[0]?.balance) - toInt(points.rows[0]?.since)) * pointValue : null,
  };
}

/** This month so far and the same days of last month, scoped like the rest of Ringkasan. */
export async function monthNumbers(db: CrmConn, merchantId: string, now: Date, scope: StoreScope = null): Promise<MonthNumbers> {
  const periods = comparablePeriods(now);
  const program = await readSavedProgram(db, merchantId);
  const pointValue = program ? program.pointValue : null;
  const [current, previous] = await Promise.all([
    figures(db, merchantId, periods.current.from, periods.current.to, scope, pointValue),
    figures(db, merchantId, periods.previous.from, periods.previous.to, scope, pointValue),
  ]);
  return { periods, current, previous };
}
