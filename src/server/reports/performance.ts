import { sql, type Kysely } from "kysely";
import { percentChange, type Change } from "@/lib/reports/change";
import type { MerchantAccess } from "@/server/auth/service";
import { hasPermission } from "@/server/auth/policy";
import type { DB } from "@/server/db/types";
import { businessDateAt } from "@/server/counter/time";
import { accessibleStoreIds } from "@/server/stores/access";
import { addDays, type ReportFilter } from "./filters";
import { AWAITING_PAYMENT, COUNTED, SOLD } from "./sales";
import { listReportStores, ordersWhere, todayFor, type ReportScope, type ReportStore } from "./scope";

/**
 * Studio home's performance card: the last 7 business days against the 7 before, counted like the
 * sales report (`SOLD`: paid orders only, #372). Today is left out because it is still running: comparing a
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

/**
 * Stores read with one window. `shift` moves their business dates onto the anchor store's calendar, so a
 * store a day ahead of the anchor lands its "yesterday" on the anchor's "yesterday". `exclude` keeps the
 * other segments' stores out of a segment that reads the whole scope.
 */
interface Segment {
  scope: ReportScope;
  exclude: readonly string[];
  today: string;
  shift: number;
}

const daysBetween = (from: string, to: string) => Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000);

/**
 * One window per business date the viewer's stores are on (#140). With a moment (`now`), each store's
 * 14 days end at its own yesterday, from its own timezone and cut-off, like the sales report for that
 * store; the card's dates are the first store's, as it links to its report. With a date, every store
 * uses it.
 */
function segmentsFor(scope: ReportScope, stores: readonly ReportStore[], today: string | Date): { anchor: string; segments: Segment[] } {
  if (typeof today === "string") return { anchor: today, segments: [{ scope, exclude: [], today, shift: 0 }] };
  const anchor = todayFor(stores, null, today);
  const byDate = new Map<string, string[]>();
  for (const store of stores) {
    const day = businessDateAt(today, store.timezone, store.cutoff);
    byDate.set(day, [...(byDate.get(day) ?? []), store.id]);
  }
  const others = [...byDate].filter(([day]) => day !== anchor);
  // The anchor's segment keeps the whole scope, so orders of a store no longer listed (deleted) still count as before.
  const segments: Segment[] = [{ scope, exclude: others.flatMap(([, ids]) => ids), today: anchor, shift: 0 }];
  for (const [day, storeIds] of others) segments.push({ scope: { merchantId: scope.merchantId, storeIds }, exclude: [], today: day, shift: daysBetween(day, anchor) });
  return { anchor, segments };
}

function segmentWhere(segment: Segment, period: Period) {
  const where = ordersWhere(segment.scope, filterFor(period));
  return segment.exclude.length ? sql`${where} AND NOT (o.store_id = ANY(${[...segment.exclude]}::uuid[]))` : where;
}

type GroupedRow = { date: string; store_id: string; channel: string; orders: number; net: string };
type DishRow = { dish_id: string; name: string; qty: string };

async function readSegment(db: Kysely<DB>, segment: Segment, single: boolean): Promise<{ grouped: GroupedRow[]; dishes: DishRow[]; tillOrders: number }> {
  const { current, previous } = performancePeriods(segment.today);
  const [grouped, dish, till] = await Promise.all([
    sql<GroupedRow>`
      SELECT o.business_date::text AS date, o.store_id, o.channel, count(*)::int AS orders, sum(o.grand_total) AS net
        FROM orders o
       WHERE ${segmentWhere(segment, { from: previous.from, to: current.to })} AND ${SOLD}
       GROUP BY 1, 2, 3`.execute(db),
    // With several segments every dish is read, so their quantities can be added up before picking the top one.
    sql<DishRow>`
      SELECT oi.dish_id, min(oi.name_snapshot) AS name, sum(oi.qty) AS qty
        FROM orders o JOIN order_items oi ON oi.order_id = o.id
       WHERE ${segmentWhere(segment, current)} AND ${SOLD} AND oi.depth = 0 AND oi.voided_at IS NULL
       GROUP BY oi.dish_id
       ORDER BY qty DESC, name
       ${single ? sql`LIMIT 1` : sql``}`.execute(db),
    // Whether the merchant traded at all: orders that reached the till and were not cancelled, paid or
    // not. Sales are paid orders only (#372), so open bills alone must not read as "no sales yet"
    // (review 5572836877 of #398).
    sql<{ orders: number }>`
      SELECT count(*)::int AS orders FROM orders o
       WHERE ${segmentWhere(segment, { from: previous.from, to: current.to })} AND ${COUNTED}`.execute(db),
  ]);
  return { grouped: grouped.rows.map((r) => ({ ...r, date: addDays(r.date, segment.shift) })), dishes: dish.rows, tillOrders: till.rows[0]?.orders ?? 0 };
}

/** The top dish over several segments' rows: most sold, then by name, as the single query orders them. */
function topDishOf(rows: readonly DishRow[]): DishRow | undefined {
  const merged = new Map<string, { dish_id: string; name: string; qty: number }>();
  for (const r of rows) {
    const m = merged.get(r.dish_id);
    merged.set(r.dish_id, { dish_id: r.dish_id, name: m && m.name < r.name ? m.name : r.name, qty: (m?.qty ?? 0) + Number(r.qty) });
  }
  const top = [...merged.values()].sort((x, y) => y.qty - x.qty || (x.name < y.name ? -1 : x.name > y.name ? 1 : 0))[0];
  return top && { ...top, qty: String(top.qty) };
}

/**
 * `stores` is the viewer's store list (`listReportStores` with the same scope). `today` is either the
 * business date every store uses, or the moment, so each store is read on its own business date.
 */
export async function weeklyPerformance(
  db: Kysely<DB>,
  scope: ReportScope,
  stores: readonly ReportStore[],
  today: string | Date,
): Promise<WeeklyPerformance> {
  const { anchor, segments } = segmentsFor(scope, stores, today);
  const { current, previous } = performancePeriods(anchor);
  const read = await Promise.all(segments.map((segment) => readSegment(db, segment, segments.length === 1)));
  const grouped = { rows: read.flatMap((r) => r.grouped) };
  const dish = { rows: segments.length === 1 ? read[0].dishes : [topDishOf(read.flatMap((r) => r.dishes))].filter((r): r is DishRow => Boolean(r)) };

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
    empty: read.every((r) => r.tillOrders === 0),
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
  /** Orders still to be paid (`AWAITING_PAYMENT`), as Laporan's `unpaidOrders` (review 5575155018 of #398). */
  unpaidOrders: number;
  /** True when the branches are on different business dates, so no single date describes the figures. */
  datesDiffer?: boolean;
  /** Pesanan yang digratiskan ke Rp0 (selesai, dibayar, bukan uji) dan nilai menunya sebelum diskon. */
  compedOrders: number;
  compedMenuValue: number;
}

/** Orders and net sales so far on one business date, counted like the sales report for the same day. */
export async function daySales(db: Kysely<DB>, scope: ReportScope, date: string): Promise<DaySales> {
  const where = ordersWhere(scope, filterFor({ from: date, to: date }));
  const { rows } = await sql<{ orders: number; net: string; unpaid: number; compedorders: number; compedmenuvalue: string }>`
    SELECT count(*) FILTER (WHERE ${SOLD})::int AS orders,
           coalesce(sum(o.grand_total) FILTER (WHERE ${SOLD}), 0) AS net,
           count(*) FILTER (WHERE ${AWAITING_PAYMENT})::int AS unpaid,
           count(*) FILTER (WHERE (o.status NOT IN ('pending_payment', 'expired', 'cancelled', 'refunded') AND o.payment_status IN ('paid', 'paid_by_partner', 'partially_refunded')) AND o.grand_total = 0 AND o.is_test = false)::int AS compedorders,
           coalesce(sum(o.subtotal) FILTER (WHERE (o.status NOT IN ('pending_payment', 'expired', 'cancelled', 'refunded') AND o.payment_status IN ('paid', 'paid_by_partner', 'partially_refunded')) AND o.grand_total = 0 AND o.is_test = false), 0) AS compedmenuvalue
      FROM orders o
     WHERE ${where}`.execute(db);
  return {
    date,
    orders: rows[0]?.orders ?? 0,
    net: Number(rows[0]?.net ?? 0),
    unpaidOrders: rows[0]?.unpaid ?? 0,
    compedOrders: rows[0]?.compedorders ?? 0,
    compedMenuValue: Number(rows[0]?.compedmenuvalue ?? 0),
  };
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
  return {
    date,
    orders: parts.reduce((sum, p) => sum + p.orders, 0),
    net: parts.reduce((sum, p) => sum + p.net, 0),
    unpaidOrders: parts.reduce((sum, p) => sum + p.unpaidOrders, 0),
    datesDiffer: byDate.size > 1,
    compedOrders: parts.reduce((sum, p) => sum + p.compedOrders, 0),
    compedMenuValue: parts.reduce((sum, p) => sum + p.compedMenuValue, 0),
  };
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
  const [weekly, sales] = await Promise.all([weeklyPerformance(db, scope, stores, now), todaySales(db, scope, stores, now)]);
  return { ...weekly, today: sales };
}
