import { sql, type Kysely } from "kysely";
import { percentChange, type Change } from "@/lib/reports/change";
import type { MerchantAccess } from "@/server/auth/service";
import { hasPermission } from "@/server/auth/policy";
import type { DB } from "@/server/db/types";
import { businessDateAt } from "@/server/counter/time";
import { accessibleStoreIds } from "@/server/stores/access";
import { addDays, type ReportFilter } from "./filters";
import { COUNTED } from "./sales";
import { listReportStores, ordersWhere, todayFor, type ReportScope, type ReportStore } from "./scope";

/**
 * Studio home's performance card: the last 7 business days against the 7 before, counted like the
 * sales report (and Counter's day close). Today is left out because it is still running: comparing a
 * half day with a whole one would show a drop every morning.
 */

export const PERIOD_DAYS = 7;

export interface Period {
  from: string;
  to: string;
}

export interface PeriodTotals {
  orders: number;
  net: number;
  /** Integer rupiah, rounded. */
  averageOrder: number;
}

export interface WeeklyPerformance {
  current: Period;
  previous: Period;
  /** No counted order in either period. */
  empty: boolean;
  totals: { current: PeriodTotals; previous: PeriodTotals };
  change: { net: Change; orders: Change; averageOrder: Change };
  /** Every day of the current period, oldest first. */
  daily: { date: string; orders: number; net: number }[];
  topDish: { dishId: string; name: string; qty: number } | null;
  topChannel: { channel: string; orders: number; net: number } | null;
  /** The viewer's stores, highest current net sales first; a store without sales is at zero. */
  stores: { storeId: string; name: string; current: PeriodTotals; previous: PeriodTotals; change: Change }[];
}

export function performancePeriods(today: string): { current: Period; previous: Period } {
  const end = addDays(today, -1);
  return {
    current: { from: addDays(end, -(PERIOD_DAYS - 1)), to: end },
    previous: { from: addDays(end, -(2 * PERIOD_DAYS - 1)), to: addDays(end, -PERIOD_DAYS) },
  };
}

const filterFor = (period: Period): ReportFilter => ({ storeId: null, channel: null, from: period.from, to: period.to });

function totals(orders: number, net: number): PeriodTotals {
  return { orders, net, averageOrder: orders ? Math.round(net / orders) : 0 };
}

/** Average order value moves by the exact averages, not the rounded rupiah shown. */
function averageChange(current: PeriodTotals, previous: PeriodTotals): Change {
  return percentChange(current.orders ? current.net / current.orders : 0, previous.orders ? previous.net / previous.orders : 0);
}

/** `stores` is the viewer's store list (`listReportStores` with the same scope); `today` the business date. */
export async function weeklyPerformance(db: Kysely<DB>, scope: ReportScope, stores: readonly ReportStore[], today: string): Promise<WeeklyPerformance> {
  const { current, previous } = performancePeriods(today);
  const [grouped, dish] = await Promise.all([
    sql<{ date: string; store_id: string; channel: string; orders: number; net: string }>`
      SELECT o.business_date::text AS date, o.store_id, o.channel, count(*)::int AS orders, sum(o.grand_total) AS net
        FROM orders o
       WHERE ${ordersWhere(scope, filterFor({ from: previous.from, to: current.to }))} AND ${COUNTED}
       GROUP BY 1, 2, 3`.execute(db),
    sql<{ dish_id: string; name: string; qty: string }>`
      SELECT oi.dish_id, min(oi.name_snapshot) AS name, sum(oi.qty) AS qty
        FROM orders o JOIN order_items oi ON oi.order_id = o.id
       WHERE ${ordersWhere(scope, filterFor(current))} AND ${COUNTED} AND oi.depth = 0 AND oi.voided_at IS NULL
       GROUP BY oi.dish_id
       ORDER BY qty DESC, name
       LIMIT 1`.execute(db),
  ]);

  const sum = (rows: typeof grouped.rows) =>
    rows.reduce((acc, r) => ({ orders: acc.orders + r.orders, net: acc.net + Number(r.net) }), { orders: 0, net: 0 });
  const inCurrent = grouped.rows.filter((r) => r.date >= current.from);
  const inPrevious = grouped.rows.filter((r) => r.date <= previous.to);

  const now = sum(inCurrent);
  const before = sum(inPrevious);
  const totalsNow = totals(now.orders, now.net);
  const totalsBefore = totals(before.orders, before.net);

  const daily: WeeklyPerformance["daily"] = [];
  for (let date = current.from; date <= current.to; date = addDays(date, 1)) {
    const day = sum(inCurrent.filter((r) => r.date === date));
    daily.push({ date, ...day });
  }

  const channels = new Map<string, { orders: number; net: number }>();
  for (const r of inCurrent) {
    const c = channels.get(r.channel) ?? { orders: 0, net: 0 };
    channels.set(r.channel, { orders: c.orders + r.orders, net: c.net + Number(r.net) });
  }
  const topChannel =
    [...channels.entries()]
      .map(([channel, c]) => ({ channel, ...c }))
      .sort((x, y) => y.net - x.net || y.orders - x.orders || x.channel.localeCompare(y.channel))[0] ?? null;

  const storeRows = stores
    .map((store) => {
      const c = sum(inCurrent.filter((r) => r.store_id === store.id));
      const p = sum(inPrevious.filter((r) => r.store_id === store.id));
      return { storeId: store.id, name: store.name, current: totals(c.orders, c.net), previous: totals(p.orders, p.net), change: percentChange(c.net, p.net) };
    })
    .sort((x, y) => y.current.net - x.current.net || x.name.localeCompare(y.name));

  const top = dish.rows[0];
  return {
    current,
    previous,
    empty: now.orders + before.orders === 0,
    totals: { current: totalsNow, previous: totalsBefore },
    change: {
      net: percentChange(totalsNow.net, totalsBefore.net),
      orders: percentChange(totalsNow.orders, totalsBefore.orders),
      averageOrder: averageChange(totalsNow, totalsBefore),
    },
    daily,
    topDish: top ? { dishId: top.dish_id, name: top.name, qty: Number(top.qty) } : null,
    topChannel,
    stores: storeRows,
  };
}

export interface DaySales {
  /** The business date. */
  date: string;
  orders: number;
  net: number;
}

/** Orders and net sales so far on one business date, counted like the sales report for the same day. */
export async function daySales(db: Kysely<DB>, scope: ReportScope, date: string): Promise<DaySales> {
  const { rows } = await sql<{ orders: number; net: string }>`
    SELECT count(*)::int AS orders, coalesce(sum(o.grand_total), 0) AS net
      FROM orders o
     WHERE ${ordersWhere(scope, filterFor({ from: date, to: date }))} AND ${COUNTED}`.execute(db);
  return { date, orders: rows[0]?.orders ?? 0, net: Number(rows[0]?.net ?? 0) };
}

/**
 * Today's sales across the viewer's stores, each store on its own business date: stores in another
 * timezone or with another cut-off can be on a different day (review of #204). `date` is the first
 * store's, as the card links to it.
 */
export async function todaySales(db: Kysely<DB>, scope: ReportScope, stores: readonly ReportStore[], now: Date): Promise<DaySales> {
  const date = todayFor(stores, null, now);
  if (stores.length === 0) return daySales(db, scope, date);
  const byDate = new Map<string, string[]>();
  for (const store of stores) {
    const day = businessDateAt(now, store.timezone, store.cutoff);
    byDate.set(day, [...(byDate.get(day) ?? []), store.id]);
  }
  const parts = await Promise.all([...byDate].map(([day, storeIds]) => daySales(db, { merchantId: scope.merchantId, storeIds }, day)));
  return { date, orders: parts.reduce((sum, p) => sum + p.orders, 0), net: parts.reduce((sum, p) => sum + p.net, 0) };
}

export type HomePerformance = WeeklyPerformance & { today: DaySales };

/**
 * The cards for the signed-in staff member, or null without `report.read`: then nothing is read, not
 * even their store list. `reach` lets the page share the layout's request-cached store access.
 */
export async function homePerformance(
  db: Kysely<DB>,
  access: Pick<MerchantAccess, "merchantId" | "membershipId" | "permissions">,
  reach?: () => Promise<ReadonlySet<string> | null>,
  now = new Date(),
): Promise<HomePerformance | null> {
  if (!hasPermission(access, "report.read")) return null;
  const ids = await (reach ? reach() : accessibleStoreIds(db, access.merchantId, access.membershipId));
  const scope: ReportScope = { merchantId: access.merchantId, storeIds: ids ? [...ids] : null };
  const stores = await listReportStores(db, scope);
  const today = todayFor(stores, null, now);
  const [weekly, sales] = await Promise.all([weeklyPerformance(db, scope, stores, today), todaySales(db, scope, stores, now)]);
  return { ...weekly, today: sales };
}
