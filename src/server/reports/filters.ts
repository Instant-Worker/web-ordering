import { isUuid } from "@/server/menu/validation";

/**
 * Filters of the Studio order list and sales report, read from the query string. Every value is
 * checked here and anything unknown falls back to "all", so a hand-edited URL never reaches a query.
 * Dates are store business dates (`orders.business_date`: the store's timezone and day cutoff), the
 * same day Counter's day close uses.
 */

export const CHANNELS = ["dine_in", "takeaway", "delivery", "grabfood", "gofood", "shopeefood"] as const;
export const ORDER_STATUSES = [
  "pending_payment",
  "expired",
  "placed",
  "sent_to_pos",
  "pos_failed",
  "preparing",
  "ready",
  "completed",
  "cancelled",
  "refunded",
] as const;
export const PAYMENT_STATUSES = ["unpaid", "pending", "paid", "on_bill", "pay_at_counter", "paid_by_partner", "partially_refunded", "refunded"] as const;

export const DEFAULT_RANGE_DAYS = 7;
export const MAX_RANGE_DAYS = 366;
const MAX_PAGE = 1000;
const SEARCH_MAX = 40;

export interface ReportFilter {
  storeId: string | null;
  from: string;
  to: string;
  channel: string | null;
}

export interface OrderFilter extends ReportFilter {
  status: string | null;
  paymentStatus: string | null;
  paymentMethod: string | null;
  /** Part of an order number. */
  q: string | null;
}

type Params = URLSearchParams | Record<string, string | string[] | undefined>;

function read(params: Params, key: string): string | null {
  if (params instanceof URLSearchParams) return params.get(key);
  const value = params[key];
  return (Array.isArray(value) ? value[0] : value) ?? null;
}

function oneOf<T extends string>(value: string | null, allowed: readonly T[]): T | null {
  return value !== null && (allowed as readonly string[]).includes(value) ? (value as T) : null;
}

export function isDate(value: string | null): value is string {
  if (!value || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

/** A calendar date moved by whole days. */
export function addDays(date: string, days: number): string {
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

/** `today` is the business date at the store the viewer looks at. */
export function parseReportFilter(params: Params, today: string): ReportFilter {
  const toParam = read(params, "to");
  const fromParam = read(params, "from");
  let to = isDate(toParam) ? toParam : today;
  let from = isDate(fromParam) ? fromParam : addDays(to, -(DEFAULT_RANGE_DAYS - 1));
  if (from > to) [from, to] = [to, from];
  if (from < addDays(to, -(MAX_RANGE_DAYS - 1))) from = addDays(to, -(MAX_RANGE_DAYS - 1));
  const store = read(params, "store");
  return {
    storeId: store && isUuid(store) ? store.toLowerCase() : null,
    from,
    to,
    channel: oneOf(read(params, "channel"), CHANNELS),
  };
}

export function parseOrderFilter(params: Params, today: string): OrderFilter {
  const method = read(params, "method");
  const q = (read(params, "q") ?? "").trim().slice(0, SEARCH_MAX);
  return {
    ...parseReportFilter(params, today),
    status: oneOf(read(params, "status"), ORDER_STATUSES),
    paymentStatus: oneOf(read(params, "payment"), PAYMENT_STATUSES),
    paymentMethod: method && /^[a-z0-9_]{1,40}$/.test(method) ? method : null,
    q: q || null,
  };
}

/**
 * The order-number search as a LIKE pattern used with `ESCAPE '\'`: the typed text matches anywhere,
 * and `%`, `_` and `\` in it are literal characters, not wildcards.
 */
export function containsPattern(q: string): string {
  return `%${q.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
}

export function parsePage(params: Params): number {
  const page = Number(read(params, "page"));
  if (!Number.isInteger(page) || page < 1) return 1;
  return Math.min(page, MAX_PAGE);
}

/** The filter as a query string for links, the pager and the export, under the names it is read from. */
export function filterQuery(filter: ReportFilter | OrderFilter): URLSearchParams {
  const query = new URLSearchParams();
  if (filter.storeId) query.set("store", filter.storeId);
  query.set("from", filter.from);
  query.set("to", filter.to);
  if (filter.channel) query.set("channel", filter.channel);
  if ("status" in filter) {
    if (filter.status) query.set("status", filter.status);
    if (filter.paymentStatus) query.set("payment", filter.paymentStatus);
    if (filter.paymentMethod) query.set("method", filter.paymentMethod);
    if (filter.q) query.set("q", filter.q);
  }
  return query;
}
