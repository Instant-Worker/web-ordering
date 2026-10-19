import "server-only";
import { sql, type Kysely } from "kysely";
import { formatIdr } from "@/lib/ordering/cart";
import { COST_CATEGORIES, COST_CATEGORY_LABELS, costInPeriod, periodMonths, type CostCategory } from "@/lib/pnl/proration";
import { foodCostSummary } from "@/server/costing/report";
import type { DB } from "@/server/db/types";
import { csvLine } from "@/server/reports/csv";
import { parseReportFilter, type ReportFilter } from "@/server/reports/filters";
import { COUNTED } from "@/server/reports/sales";
import { listReportStores, ordersWhere, storesFor, type ReportScope } from "@/server/reports/scope";
import { listCosts } from "./costs";

/*
 * Profit and loss per store (ADR-052), for the period's business dates.
 *
 * - Sold orders: the orders the day close counts (`ordersWhere` + `COUNTED`, so test orders are out with
 *   ADR-058) plus cancelled orders that were paid and refunded, which stay as "batal dan refund". A
 *   cancelled order keeps the totals it had before the cancel (ADR-057), so it is priced like any other.
 * - Penjualan kotor: subtotal less the PB1 and service charges included in prices. Charges added on
 *   top (`charge_total`) and rounding are never sales.
 * - Batal dan refund: succeeded refunds of those orders in sales terms: refund × the order's sales
 *   after discount / its grand total, rounded half up per refund, at most the order's sales. For a
 *   cancelled order the share is of what was paid on it instead, since all of that goes back: a
 *   part-paid cancel nets to 0. A cancelled order left at 0 totals by a cancel before #312 is read
 *   from its succeeded refunds: that money is its gross and its refund (ADR-057). No row is changed.
 * - Food cost: what orders took from ingredient stock (`foodCostSummary`, ADR-051), with the share of
 *   item sales it covers; an item without a recipe is uncosted, never 0.
 * - Operating costs prorated per day (`costInPeriod`). Head-office costs only in the all-stores column,
 *   and only for staff who see every store.
 */

export type CostRows = Record<CostCategory, number>;

export interface PnlColumn {
  /** Null for the all-stores column. */
  storeId: string | null;
  name: string;
  gross: number;
  discounts: number;
  refunds: number;
  net: number;
  foodCost: number;
  grossProfit: number;
  costs: CostRows;
  opex: number;
  operatingProfit: number;
  /** Item sales whose items took ingredients, and all item sales, for the recipe coverage. */
  costedSales: number;
  itemSales: number;
  /** Basis points of item sales with food cost; null without sales. */
  coverageBp: number | null;
}

export interface ProfitAndLoss {
  from: string;
  to: string;
  months: { month: string; days: number; of: number }[];
  stores: PnlColumn[];
  /** The sum of the stores plus head-office costs; null when only one store is shown and there is no head office. */
  all: PnlColumn | null;
  /** Head-office costs of the period, or null when the viewer may not see them or filtered to one store. */
  headOffice: { costs: CostRows; total: number } | null;
  /** The viewer is limited to some stores, so head-office costs are never theirs to see. */
  storeLimited: boolean;
  /** Top-level dishes sold in the period without food cost on at least one item. */
  uncostedDishes: number;
}

const n = (value: unknown) => Number(value ?? 0);
const zeroCosts = (): CostRows => Object.fromEntries(COST_CATEGORIES.map((c) => [c, 0])) as CostRows;
const coverage = (costed: number, total: number) => (total > 0 ? Math.round((costed * 10_000) / total) : null);

function finish(column: Omit<PnlColumn, "net" | "grossProfit" | "opex" | "operatingProfit" | "coverageBp">): PnlColumn {
  const net = column.gross - column.discounts - column.refunds;
  const grossProfit = net - column.foodCost;
  const opex = COST_CATEGORIES.reduce((sum, c) => sum + column.costs[c], 0);
  return { ...column, net, grossProfit, opex, operatingProfit: grossProfit - opex, coverageBp: coverage(column.costedSales, column.itemSales) };
}

/** Gross, discounts and refunds per store, in sales terms. */
async function salesByStore(db: Kysely<DB>, scope: ReportScope, filter: ReportFilter) {
  const where = ordersWhere(scope, filter);
  const whereAnyDate = ordersWhere(scope, filter, { dates: false });
  const { rows } = await sql<{ store_id: string; gross: string; discounts: string; refunds: string }>`
    WITH good_refunds AS (
      SELECT r.id, r.amount, coalesce(r.order_id, p.order_id) AS order_id, coalesce(r.table_session_id, p.table_session_id) AS session_id
        FROM refunds r JOIN payments p ON p.id = r.payment_id
       WHERE r.status = 'succeeded'),
    sold AS (
      SELECT o.id, o.store_id, o.table_session_id, o.status, o.subtotal, o.discount_total, o.grand_total,
             -- Cancelled before #312, when a cancel repriced the order to 0: read from its refunds.
             o.status = 'cancelled' AND o.grand_total = 0 AS zeroed
        FROM orders o
       WHERE ${where}
         AND (${COUNTED} OR (o.status = 'cancelled' AND EXISTS (SELECT 1 FROM good_refunds g WHERE g.order_id = o.id)))),
    included AS (
      SELECT oc.order_id, sum(oc.amount) AS amount
        FROM order_charges oc
       WHERE oc.order_id IN (SELECT id FROM sold) AND oc.is_inclusive AND oc.type IN ('tax', 'service')
       GROUP BY oc.order_id),
    -- What the guest paid on the order itself (refunds do not change a payment's amount or status).
    paid_on_order AS (
      SELECT pm.order_id, sum(pm.amount) AS amount
        FROM payments pm
       WHERE pm.order_id IN (SELECT id FROM sold) AND pm.status = 'paid'
       GROUP BY pm.order_id),
    refunded_on_order AS (
      SELECT g.order_id, sum(g.amount) AS amount FROM good_refunds g WHERE g.order_id IN (SELECT id FROM sold) GROUP BY g.order_id),
    priced AS (
      SELECT s.id, s.store_id,
             CASE WHEN s.zeroed THEN coalesce(r.amount, 0) ELSE s.subtotal - coalesce(i.amount, 0) END AS gross,
             CASE WHEN s.zeroed THEN 0 ELSE s.discount_total END AS discount_total,
             CASE WHEN s.zeroed THEN coalesce(r.amount, 0) ELSE s.subtotal - coalesce(i.amount, 0) - s.discount_total END AS sales,
             -- What a refund is a share of. A live order's refunds are of its grand total; a cancelled
             -- order's are of what was paid on it, all of which goes back, so a part-paid cancel refunds
             -- its sales in full. A zeroed order's refunds are its sales one for one.
             CASE WHEN s.zeroed THEN coalesce(r.amount, 0)
                  WHEN s.status = 'cancelled' THEN coalesce(nullif(pd.amount, 0), s.grand_total)
                  ELSE s.grand_total END AS basis
        FROM sold s
        LEFT JOIN included i ON i.order_id = s.id
        LEFT JOIN paid_on_order pd ON pd.order_id = s.id
        LEFT JOIN refunded_on_order r ON r.order_id = s.id),
    -- A refund of one order, in that order's sales terms.
    order_refunds AS (
      SELECT p.store_id,
             least(greatest(p.sales, 0), sum(round(g.amount::numeric * greatest(p.sales, 0) / p.basis))) AS amount
        FROM priced p JOIN good_refunds g ON g.order_id = p.id
       WHERE p.basis > 0
       GROUP BY p.id, p.store_id, p.sales),
    -- A table session's refund, in terms of the session's whole bill at the store, in the period of the
    -- session's first order there, as the sales report and the day close date a session (sales.ts). A
    -- bill open across midnight is so counted once, not in each period that holds one of its rounds.
    session_sold AS (
      SELECT o.id, o.store_id, o.table_session_id, o.business_date, o.subtotal, o.discount_total, o.grand_total
        FROM orders o
       WHERE ${whereAnyDate} AND o.table_session_id IS NOT NULL
         AND (${COUNTED} OR (o.status = 'cancelled' AND EXISTS (SELECT 1 FROM good_refunds g WHERE g.order_id = o.id)))),
    sessions AS (
      SELECT s.store_id, s.table_session_id AS id,
             greatest(sum(s.subtotal - coalesce(i.amount, 0) - s.discount_total), 0) AS sales, sum(s.grand_total) AS grand_total
        FROM session_sold s
        LEFT JOIN (
          SELECT oc.order_id, sum(oc.amount) AS amount FROM order_charges oc
           WHERE oc.order_id IN (SELECT id FROM session_sold) AND oc.is_inclusive AND oc.type IN ('tax', 'service')
           GROUP BY oc.order_id
        ) i ON i.order_id = s.id
       GROUP BY s.store_id, s.table_session_id
      HAVING min(s.business_date) BETWEEN ${filter.from}::date AND ${filter.to}::date),
    session_refunds AS (
      SELECT s.store_id, least(s.sales, sum(round(g.amount::numeric * s.sales / s.grand_total))) AS amount
        FROM sessions s JOIN good_refunds g ON g.order_id IS NULL AND g.session_id = s.id
       WHERE s.grand_total > 0
       GROUP BY s.store_id, s.id, s.sales),
    refunds_by_store AS (
      SELECT store_id, sum(amount) AS amount
        FROM (SELECT * FROM order_refunds UNION ALL SELECT * FROM session_refunds) x
       GROUP BY store_id)
    SELECT p.store_id, sum(p.gross) AS gross, sum(p.discount_total) AS discounts, coalesce(min(r.amount), 0) AS refunds
      FROM priced p LEFT JOIN refunds_by_store r ON r.store_id = p.store_id
     GROUP BY p.store_id`.execute(db);
  return new Map(rows.map((r) => [r.store_id, { gross: n(r.gross), discounts: n(r.discounts), refunds: n(r.refunds) }]));
}

/**
 * The P&L's period from the query string: the dates given, else this month so far (the period costs
 * are entered for). The same in the page and the CSV, so both show one selection.
 */
export function parsePnlFilter(params: URLSearchParams | Record<string, string | string[] | undefined>, today: string): ReportFilter {
  const read = (key: string) => (params instanceof URLSearchParams ? params.get(key) : [params[key]].flat()[0]) ?? undefined;
  const filter = parseReportFilter({ from: read("from") ?? `${today.slice(0, 7)}-01`, to: read("to") ?? today, store: read("store") }, today);
  return { ...filter, channel: null };
}

export async function profitAndLoss(db: Kysely<DB>, scope: ReportScope, input: ReportFilter): Promise<ProfitAndLoss> {
  // Costs have no channel, so neither does the P&L.
  const filter: ReportFilter = { ...input, channel: null };
  const shown = storesFor(scope, filter.storeId);
  const [stores, sales, food, costs] = await Promise.all([
    listReportStores(db, scope),
    salesByStore(db, scope, filter),
    foodCostSummary(db, scope, filter),
    listCosts(db, scope, { from: filter.from, to: filter.to }),
  ]);
  const columns = stores.filter((s) => !shown || shown.includes(s.id));
  const foodByStore = new Map(food.stores.map((s) => [s.storeId, s]));
  const costsByStore = new Map<string | null, CostRows>();
  for (const cost of costs) {
    const rows = costsByStore.get(cost.storeId) ?? zeroCosts();
    rows[cost.category] += costInPeriod(cost, filter.from, filter.to);
    costsByStore.set(cost.storeId, rows);
  }

  const storeColumns = columns.map((store) => {
    const s = sales.get(store.id);
    const f = foodByStore.get(store.id);
    return finish({
      storeId: store.id,
      name: store.name,
      gross: s?.gross ?? 0,
      discounts: s?.discounts ?? 0,
      refunds: s?.refunds ?? 0,
      foodCost: f?.foodCost ?? 0,
      costs: costsByStore.get(store.id) ?? zeroCosts(),
      costedSales: f?.costedAmount ?? 0,
      itemSales: f?.amount ?? 0,
    });
  });

  // Head-office costs belong to the whole merchant: only an unfiltered view by staff who see every store.
  const withHeadOffice = scope.storeIds === null && filter.storeId === null;
  const headCosts = withHeadOffice ? (costsByStore.get(null) ?? zeroCosts()) : null;
  const headOffice = headCosts ? { costs: headCosts, total: COST_CATEGORIES.reduce((sum, c) => sum + headCosts[c], 0) } : null;

  let all: PnlColumn | null = null;
  if (storeColumns.length > 1 || (headOffice && headOffice.total > 0)) {
    const sum = (key: "gross" | "discounts" | "refunds" | "foodCost" | "costedSales" | "itemSales") => storeColumns.reduce((total, c) => total + c[key], 0);
    const allCosts = zeroCosts();
    for (const c of COST_CATEGORIES) allCosts[c] = storeColumns.reduce((total, col) => total + col.costs[c], 0) + (headCosts?.[c] ?? 0);
    all = finish({
      storeId: null,
      name: "Semua",
      gross: sum("gross"),
      discounts: sum("discounts"),
      refunds: sum("refunds"),
      foodCost: sum("foodCost"),
      costs: allCosts,
      costedSales: sum("costedSales"),
      itemSales: sum("itemSales"),
    });
  }

  return {
    from: filter.from,
    to: filter.to,
    months: periodMonths(filter.from, filter.to),
    stores: storeColumns,
    all,
    headOffice,
    storeLimited: scope.storeIds !== null,
    uncostedDishes: food.dishes.filter((d) => d.uncostedQty > 0).length,
  };
}

/** Basis points as "78,4%". */
export function formatShare(bp: number | null): string {
  if (bp === null) return "-";
  return `${(bp / 100).toFixed(1).replace(".", ",")}%`;
}

/** The rows of the P&L in screen order: label, value per column, and whether it is a subtotal. */
export function pnlRows(report: ProfitAndLoss): { label: string; key: string; values: (number | string)[]; total?: boolean; indent?: boolean }[] {
  const cols = report.all ? [...report.stores, report.all] : report.stores;
  const row = (label: string, key: string, pick: (c: PnlColumn) => number | string, flags: { total?: boolean; indent?: boolean } = {}) => ({
    label,
    key,
    values: cols.map(pick),
    ...flags,
  });
  return [
    row("Penjualan kotor", "gross", (c) => c.gross),
    row("Diskon", "discounts", (c) => -c.discounts, { indent: true }),
    row("Batal dan refund", "refunds", (c) => -c.refunds, { indent: true }),
    row("Penjualan bersih", "net", (c) => c.net, { total: true }),
    // Sales without any costed item have no food cost to show: say so instead of a 0.
    row("Food cost", "foodCost", (c) => (c.costedSales === 0 && c.itemSales > 0 ? "Belum ada resep" : -c.foodCost), { indent: true }),
    row("Laba kotor", "grossProfit", (c) => c.grossProfit, { total: true }),
    ...COST_CATEGORIES.map((cat) => row(COST_CATEGORY_LABELS[cat], cat, (c) => -c.costs[cat], { indent: true })),
    row("Biaya operasional", "opex", (c) => -c.opex, { total: true }),
    row("Laba operasional", "operatingProfit", (c) => c.operatingProfit, { total: true }),
    row("Cakupan resep", "coverage", (c) => formatShare(c.coverageBp)),
  ];
}

/** The notes under the table, the same on screen and in the CSV. */
export function pnlNotes(report: ProfitAndLoss): string[] {
  const prorata = report.months.filter((m) => m.days < m.of).map((m) => `${m.days} dari ${m.of} hari (${m.month})`);
  const notes = [
    "PB1 dan service charge tidak dihitung sebagai penjualan. Pesanan uji tidak dihitung.",
    "Batal dan refund: uang yang dikembalikan untuk pesanan periode ini, tanpa bagian pajak dan biaya.",
    prorata.length ? `Biaya bulanan diprorata per hari: ${prorata.join(", ")}.` : "Biaya bulanan dihitung penuh untuk bulan yang lengkap.",
    // Head-office money is said once, with its amount, and only when there is a Semua column holding it.
    headOfficeShown(report)
      ? `Biaya pusat periode ini ${formatIdr(report.headOffice!.total)}, hanya masuk kolom Semua.`
      : report.headOffice
        ? null
        : report.storeLimited
          ? "Biaya pusat tidak ditampilkan untuk akses per cabang."
          : "Biaya pusat hanya masuk kolom Semua, tanpa filter cabang.",
    "Food cost hanya dari menu yang punya resep saat dipesan; lihat baris Cakupan resep.",
  ];
  return notes.filter((note): note is string => note !== null);
}

/** Head-office costs appear only in the Semua column, so only when that column exists and holds some. */
function headOfficeShown(report: ProfitAndLoss): boolean {
  return Boolean(report.all && report.headOffice && report.headOffice.total > 0);
}

/** The P&L as CSV, the same numbers as the screen: one row per line, one column per store and Semua. */
export function* pnlCsvLines(report: ProfitAndLoss): Generator<string> {
  const cols = report.all ? [...report.stores, report.all] : report.stores;
  yield csvLine(["Laba rugi", ...cols.map((c) => c.name)]);
  yield csvLine(["Periode", `${report.from} s/d ${report.to}`]);
  // The screen's "-" (no recipe coverage to show) is an empty cell: the formula guard would write it as
  // "'-", which spreadsheets show with the apostrophe (#497).
  for (const r of pnlRows(report)) yield csvLine([r.label, ...r.values.map((v) => (v === "-" ? null : v))]);
  if (headOfficeShown(report)) yield csvLine(["Biaya pusat (dalam Semua)", ...cols.map((c) => (c.storeId === null ? -report.headOffice!.total : null))]);
  for (const note of pnlNotes(report)) yield csvLine(["Catatan", note]);
}
