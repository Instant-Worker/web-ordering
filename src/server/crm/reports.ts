import { sql, type SqlBool } from "kysely";
import { toInt, type CrmConn } from "./db";
import { liveStampsOf } from "./live-stamps";
import { listTiers, readProgram } from "./program";
import type { StoreScope } from "./scope";
import { notTestCustomer } from "./test-customers";

export interface CrmOverview {
  members: number;
  newMembers: number;
  /** Members with a completed order in the period. */
  activeMembers: number;
  /** Share of members with at least one order who came back for a second. */
  repeatRate: number;
  /** Share of completed-order revenue in the period that came from identified customers. */
  memberRevenueShare: number;
  memberRevenue: number;
  averageMemberOrder: number;
  points: { earned: number; redeemed: number; expired: number; outstanding: number; outstandingValue: number | null };
  tiers: { id: string; name: string; color: string; members: number }[];
  /** Orders identified to a member, per ordering source. */
  identification: { source: string; orders: number; identified: number }[];
  /** One row per day in the period, oldest first. */
  daily: { day: string; newMembers: number; memberOrders: number; memberRevenue: number }[];
}

/**
 * The CRM home numbers for one merchant over [from, to). With a scope, members are the customers who
 * ordered at one of those stores, order figures count only orders placed there, and point figures
 * are those members' points.
 */
export async function crmOverview(db: CrmConn, merchantId: string, from: Date, to: Date, scope: StoreScope = null): Promise<CrmOverview> {
  // Read-only: a merchant whose CRM has not started yet has no programme row, and this page does not create one.
  const program = await readProgram(db, merchantId);
  const stores = scope ? [...scope] : null;
  /** The customer in `column` is not a test customer (ADR-079): their orders count as a guest's who gave no number. */
  const real = (column: string) => notTestCustomer(merchantId, column);
  /** The customer in `column` is a real one who ordered at a store in scope. */
  const memberInScope = (column: string) =>
    stores
      ? sql<SqlBool>`${real(column)} AND EXISTS (SELECT 1 FROM crm_orders so WHERE so.merchant_id = ${merchantId} AND so.customer_id = ${sql.ref(column)} AND so.store_id = ANY(${stores}::uuid[]))`
      : real(column);
  /** The order's store, in `column`, is in scope. */
  const storeInScope = (column: string) => (stores ? sql<SqlBool>`${sql.ref(column)} = ANY(${stores}::uuid[])` : sql<SqlBool>`true`);
  const [customers, orders, points, outstanding, tiers, tierCounts, identification, daily] = await Promise.all([
    db
      .selectFrom("crm_customers")
      .select([
        sql<string>`count(*)`.as("members"),
        sql<string>`count(*) filter (where created_at >= ${from} and created_at < ${to})`.as("new_members"),
        sql<string>`count(*) filter (where order_count >= 1)`.as("buyers"),
        sql<string>`count(*) filter (where order_count >= 2)`.as("repeaters"),
      ])
      .where("merchant_id", "=", merchantId)
      .where("status", "=", "active")
      .where(memberInScope("crm_customers.id"))
      .executeTakeFirstOrThrow(),
    db
      .selectFrom("crm_orders")
      .select([
        sql<string>`coalesce(sum(counted_spend) filter (where ${real("crm_orders.customer_id")}), 0)`.as("member_revenue"),
        sql<string>`count(*) filter (where customer_id is not null and counted_spend > 0 and ${real("crm_orders.customer_id")})`.as("member_orders"),
        sql<string>`count(distinct customer_id) filter (where counted_spend > 0 and ${real("crm_orders.customer_id")})`.as("active"),
        sql<string>`coalesce(sum(grand_total - refunded_amount) filter (where status = 'completed'), 0)`.as("all_revenue"),
      ])
      .where("merchant_id", "=", merchantId)
      .where("ordered_at", ">=", from)
      .where("ordered_at", "<", to)
      .where(storeInScope("crm_orders.store_id"))
      .executeTakeFirstOrThrow(),
    db
      .selectFrom("crm_point_transactions")
      .select([
        sql<string>`coalesce(sum(points) filter (where kind in ('earn','bonus')), 0)`.as("earned"),
        sql<string>`coalesce(-sum(points) filter (where kind = 'redeem'), 0) - coalesce(sum(points) filter (where kind = 'restore'), 0)`.as("redeemed"),
        sql<string>`coalesce(-sum(points) filter (where kind = 'expire'), 0)`.as("expired"),
      ])
      .where("merchant_id", "=", merchantId)
      .where("status", "=", "posted")
      .where("created_at", ">=", from)
      .where("created_at", "<", to)
      .where(memberInScope("crm_point_transactions.customer_id"))
      .executeTakeFirstOrThrow(),
    // A stamp card's outstanding is its live stamps (one definition, live-stamps.ts); points keep the cached balance.
    db
      .selectFrom("crm_customers as c")
      .select(sql<string>`coalesce(sum(${program?.mode === "stamps" ? liveStampsOf(to) : sql.ref("c.points_balance")}), 0)`.as("points"))
      .where("c.merchant_id", "=", merchantId)
      .where("c.status", "=", "active")
      .where(memberInScope("c.id"))
      .executeTakeFirstOrThrow(),
    listTiers(db, merchantId),
    db
      .selectFrom("crm_customers")
      .select(["tier_id", (eb) => eb.fn.countAll<string>().as("n")])
      .where("merchant_id", "=", merchantId)
      .where("status", "=", "active")
      .where(memberInScope("crm_customers.id"))
      .groupBy("tier_id")
      .execute(),
    db
      .selectFrom("crm_orders")
      .select(["source", (eb) => eb.fn.countAll<string>().as("orders"), sql<string>`count(customer_id) filter (where ${real("crm_orders.customer_id")})`.as("identified")])
      .where("merchant_id", "=", merchantId)
      .where("ordered_at", ">=", from)
      .where("ordered_at", "<", to)
      .where("status", "not in", ["cancelled", "expired", "pending_payment"])
      .where(storeInScope("crm_orders.store_id"))
      .groupBy("source")
      .orderBy("orders", "desc")
      .execute(),
    sql<{ day: string; new_members: string; member_orders: string; member_revenue: string }>`
      WITH days AS (
        SELECT generate_series(
                 date_trunc('day', ${from}::timestamptz AT TIME ZONE 'Asia/Jakarta'),
                 date_trunc('day', (${to}::timestamptz - interval '1 second') AT TIME ZONE 'Asia/Jakarta'),
                 interval '1 day') AS day
      )
      SELECT to_char(d.day, 'YYYY-MM-DD') AS day,
             (SELECT count(*) FROM crm_customers c
               WHERE c.merchant_id = ${merchantId} AND c.status = 'active'
                 AND (c.created_at AT TIME ZONE 'Asia/Jakarta') >= d.day
                 AND (c.created_at AT TIME ZONE 'Asia/Jakarta') < d.day + interval '1 day'
                 AND ${memberInScope("c.id")})::text AS new_members,
             (SELECT count(*) FROM crm_orders o
               WHERE o.merchant_id = ${merchantId} AND o.customer_id IS NOT NULL AND o.counted_spend > 0 AND ${real("o.customer_id")}
                 AND (o.ordered_at AT TIME ZONE 'Asia/Jakarta') >= d.day
                 AND (o.ordered_at AT TIME ZONE 'Asia/Jakarta') < d.day + interval '1 day'
                 AND ${storeInScope("o.store_id")})::text AS member_orders,
             (SELECT coalesce(sum(o.counted_spend), 0) FROM crm_orders o
               WHERE o.merchant_id = ${merchantId} AND o.customer_id IS NOT NULL AND ${real("o.customer_id")}
                 AND (o.ordered_at AT TIME ZONE 'Asia/Jakarta') >= d.day
                 AND (o.ordered_at AT TIME ZONE 'Asia/Jakarta') < d.day + interval '1 day'
                 AND ${storeInScope("o.store_id")})::text AS member_revenue
        FROM days d
       ORDER BY d.day`.execute(db),
  ]);
  const memberRevenue = toInt(orders.member_revenue);
  const allRevenue = toInt(orders.all_revenue);
  const memberOrders = toInt(orders.member_orders);
  const buyers = toInt(customers.buyers);
  const outstandingPoints = toInt(outstanding.points);
  return {
    members: toInt(customers.members),
    newMembers: toInt(customers.new_members),
    activeMembers: toInt(orders.active),
    repeatRate: buyers ? toInt(customers.repeaters) / buyers : 0,
    memberRevenueShare: allRevenue ? Math.min(1, memberRevenue / allRevenue) : 0,
    memberRevenue,
    averageMemberOrder: memberOrders ? Math.round(memberRevenue / memberOrders) : 0,
    points: {
      earned: toInt(points.earned),
      redeemed: Math.max(0, toInt(points.redeemed)),
      expired: toInt(points.expired),
      outstanding: outstandingPoints,
      // A stamp has no rupiah value (ADR-075): the type says so, not each caller (Hermes on #609).
      outstandingValue: program && program.mode !== "stamps" ? outstandingPoints * program.pointValue : null,
    },
    tiers: tiers.map((t) => ({
      id: t.id,
      name: t.name,
      color: t.color,
      members: toInt(tierCounts.find((c) => c.tier_id === t.id)?.n),
    })),
    identification: identification.map((r) => ({ source: r.source, orders: toInt(r.orders), identified: toInt(r.identified) })),
    daily: daily.rows.map((r) => ({
      day: r.day,
      newMembers: toInt(r.new_members),
      memberOrders: toInt(r.member_orders),
      memberRevenue: toInt(r.member_revenue),
    })),
  };
}
