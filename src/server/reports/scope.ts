import { sql, type Kysely, type RawBuilder, type SqlBool } from "kysely";
import { businessDateAt } from "@/server/counter/time";
import type { DB } from "@/server/db/types";
import { realOrder } from "@/server/order/test-orders";
import type { ReportFilter } from "./filters";

/**
 * Whose orders a Studio report reads: one merchant, and the stores the staff member may manage
 * (`accessibleStoreIds`, null for every store). Every report query goes through `ordersWhere`, so
 * the merchant, the store limit and the test-order exclusion cannot be left out of one of them.
 */
export interface ReportScope {
  merchantId: string;
  storeIds: readonly string[] | null;
}

export interface ReportStore {
  id: string;
  name: string;
  timezone: string;
  cutoff: string;
}

/** The stores a query reads: the filter's store when the viewer may see it, otherwise the viewer's stores. */
export function storesFor(scope: ReportScope, storeId: string | null): readonly string[] | null {
  if (!storeId) return scope.storeIds;
  return !scope.storeIds || scope.storeIds.includes(storeId) ? [storeId] : [];
}

/**
 * The filter as a condition on `orders o`. `dates: false` leaves the business-date range out, for a
 * caller that applies it differently (table sessions are dated by their first order).
 */
export function ordersWhere(scope: ReportScope, filter: ReportFilter, options: { dates?: boolean } = {}): RawBuilder<SqlBool> {
  const stores = storesFor(scope, filter.storeId);
  // Test orders (ADR-058) are never in a report, so P&L and the daily summary leave them out too.
  const parts: RawBuilder<unknown>[] = [sql`o.merchant_id = ${scope.merchantId}::uuid`, realOrder("o")];
  if (options.dates !== false) parts.push(sql`o.business_date BETWEEN ${filter.from}::date AND ${filter.to}::date`);
  if (stores) parts.push(stores.length ? sql`o.store_id = ANY(${[...stores]}::uuid[])` : sql`false`);
  if (filter.channel) parts.push(sql`o.channel = ${filter.channel}`);
  return sql<SqlBool>`(${sql.join(parts, sql` AND `)})`;
}

/** The viewer's stores that still exist, by name, with what is needed to tell their business date. */
export async function listReportStores(db: Kysely<DB>, scope: ReportScope): Promise<ReportStore[]> {
  if (scope.storeIds && scope.storeIds.length === 0) return [];
  let query = db
    .selectFrom("stores as s")
    .innerJoin("merchant_settings as ms", "ms.merchant_id", "s.merchant_id")
    .leftJoin("store_settings as ss", "ss.store_id", "s.id")
    .select(["s.id", "s.name", "s.timezone", sql<string>`coalesce(ss.business_day_cutoff, ms.business_day_cutoff)::text`.as("cutoff")])
    .where("s.merchant_id", "=", scope.merchantId)
    .where("s.deleted_at", "is", null);
  if (scope.storeIds) query = query.where("s.id", "in", [...scope.storeIds]);
  return query.orderBy("s.name").execute();
}

/**
 * Today's business date where the viewer looks: the chosen store, or the first of their stores.
 * It sets the default date range, so "last 7 days" means the store's days, not the server's.
 */
export function todayFor(stores: readonly ReportStore[], storeId: string | null | undefined, now = new Date()): string {
  const store = stores.find((s) => s.id === storeId) ?? stores[0];
  return businessDateAt(now, store?.timezone ?? "Asia/Jakarta", store?.cutoff ?? "04:00");
}
