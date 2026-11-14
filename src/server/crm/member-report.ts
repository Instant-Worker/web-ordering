import { sql } from "kysely";
import { maskName, reportContact } from "./contact";
import { toCsv, type CsvValue } from "./csv";
import { customerFilterCondition, customerFiltersFor, customerSearch, type CustomerFilter } from "./customers";
import { toInt, type CrmConn } from "./db";
import { ledgerLabels, loyaltyWords } from "./labels";
import { liveStampsOf } from "./live-stamps";
import { readProgram } from "./program";
import { customerInScope, type CustomerEb, type StoreScope } from "./scope";
import { unformatNumber } from "@/lib/number-input";

/*
 * The CRM "Laporan" tab: a filtered member list and the points ledger, on screen and as CSV (#99).
 * Filters arrive as URL parameters, so the page, its links and the export read them the same way.
 * Anything that does not parse is dropped rather than refused: a stale bookmark still opens.
 */

/** Exports stop here; the page tells staff to narrow the filters when there are more rows. */
export const REPORT_EXPORT_LIMIT = 50_000;

/** True when the filters match more rows than one CSV holds. Both reports and both exports use this. */
export const exportIsCapped = (total: number) => total > REPORT_EXPORT_LIMIT;

const WIB_OFFSET_MS = 7 * 3_600_000;
const DAY_MS = 86_400_000;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MAX_PERIOD_DAYS = 366;

export type ReportParams = URLSearchParams | Record<string, string | string[] | undefined>;

function read(params: ReportParams, key: string): string | undefined {
  const value = params instanceof URLSearchParams ? params.get(key) : params[key];
  const first = Array.isArray(value) ? value[0] : value;
  const trimmed = first?.trim();
  return trimmed ? trimmed : undefined;
}

/** "2026-07-01" on the Jakarta calendar, from a Date. */
export function toWibDay(date: Date): string {
  return new Date(date.getTime() + WIB_OFFSET_MS).toISOString().slice(0, 10);
}

/** Midnight in Jakarta at the start of `day`. */
export function wibDayStart(day: string): Date {
  return new Date(`${day}T00:00:00+07:00`);
}

const wibDayEnd = (day: string) => new Date(wibDayStart(day).getTime() + DAY_MS);

/** "2026-10-05 14:03" in Jakarta time, for exports. */
function wibDateTime(date: Date | null): string {
  return date ? new Date(date.getTime() + WIB_OFFSET_MS).toISOString().slice(0, 16).replace("T", " ") : "";
}

function parseDay(raw: string | undefined): string | undefined {
  if (!raw || !/^\d{4}-\d{2}-\d{2}$/.test(raw)) return undefined;
  const start = wibDayStart(raw);
  // Rejects 2026-02-30, which Date would roll over to March.
  return Number.isNaN(start.getTime()) || toWibDay(start) !== raw ? undefined : raw;
}

/** A whole, non-negative amount; "100.000" as typed in Indonesia counts. */
function parseAmount(raw: string | undefined): number | undefined {
  const digits = raw === undefined ? undefined : unformatNumber(raw);
  return digits && /^\d{1,13}$/.test(digits) ? Number(digits) : undefined;
}

const parseId = (raw: string | undefined) => (raw && UUID.test(raw) ? raw.toLowerCase() : undefined);
const parseSearch = (raw: string | undefined) => raw?.slice(0, 80);

function orderedRange(min: number | undefined, max: number | undefined): [number | undefined, number | undefined] {
  return min !== undefined && max !== undefined && min > max ? [max, min] : [min, max];
}

export function parsePage(params: ReportParams): number {
  const page = Number(read(params, "page"));
  return Number.isInteger(page) && page > 1 ? Math.min(page, 10_000) : 1;
}

/** Staff asked for full phone numbers and emails. Whether they may see them is the caller's check. */
export const wantsFullContact = (params: ReportParams) => read(params, "contact") === "full";

// ---------------------------------------------------------------- Member report

const MEMBER_SORTS = ["name", "tier", "points", "spend", "visits", "last_visit", "joined"] as const;
export type MemberSort = (typeof MEMBER_SORTS)[number];
type SortDirection = "asc" | "desc";

export interface MemberFilters {
  search?: string;
  tierId?: string;
  /** The store of the member's first order: where they joined, since a profile starts with that order. */
  storeId?: string;
  joinedFrom?: string;
  joinedTo?: string;
  pointsMin?: number;
  pointsMax?: number;
  spendMin?: number;
  spendMax?: number;
  /** A Daftar pelanggan chip ("Unduh daftar" carries it, review of #511); "all" is no filter. */
  filter?: Exclude<CustomerFilter, "all">;
  /** The clock the chip reads; defaults to now. */
  now?: Date;
  /**
   * A stamp card's report (set by `parseMemberFilters` from the mode): the balance column, its sort and
   * its min/max read live stamps (`liveStampsOf`), as Daftar pelanggan does, not the cached balance.
   */
  stamps?: true;
  sort: MemberSort;
  dir: SortDirection;
}

export const DEFAULT_MEMBER_SORT: Pick<MemberFilters, "sort" | "dir"> = { sort: "last_visit", dir: "desc" };

/**
 * The report's filters from the URL. A stamp card has no levels, so a level, the "Level tertinggi"
 * chip and the level sort in the URL are ignored as the screen hides them (Hermes on #604): a stale
 * link or bookmark cannot filter or order a stamp card's list by levels it does not use.
 */
export function parseMemberFilters(params: ReportParams, mode = "points"): MemberFilters {
  const levels = mode !== "stamps";
  const sort = MEMBER_SORTS.find((s) => s === read(params, "sort") && (levels || s !== "tier"));
  const dir = read(params, "dir");
  let joinedFrom = parseDay(read(params, "joined_from"));
  let joinedTo = parseDay(read(params, "joined_to"));
  if (joinedFrom && joinedTo && joinedFrom > joinedTo) [joinedFrom, joinedTo] = [joinedTo, joinedFrom];
  const [pointsMin, pointsMax] = orderedRange(parseAmount(read(params, "points_min")), parseAmount(read(params, "points_max")));
  const [spendMin, spendMax] = orderedRange(parseAmount(read(params, "spend_min")), parseAmount(read(params, "spend_max")));
  return {
    search: parseSearch(read(params, "q")),
    tierId: levels ? parseId(read(params, "tier")) : undefined,
    storeId: parseId(read(params, "store")),
    joinedFrom,
    joinedTo,
    pointsMin,
    pointsMax,
    spendMin,
    spendMax,
    filter: customerFiltersFor(mode).find((f) => f.key !== "all" && f.key === read(params, "filter"))?.key as MemberFilters["filter"],
    sort: sort ?? DEFAULT_MEMBER_SORT.sort,
    dir: sort ? (dir === "asc" ? "asc" : "desc") : DEFAULT_MEMBER_SORT.dir,
    ...(levels ? {} : { stamps: true as const }),
  };
}

/** The URL parameters for `filters`, leaving out defaults so links stay short. */
export function memberFilterParams(filters: MemberFilters): URLSearchParams {
  const params = new URLSearchParams();
  const set = (key: string, value: string | number | undefined) => value !== undefined && params.set(key, String(value));
  set("q", filters.search);
  set("tier", filters.tierId);
  set("store", filters.storeId);
  set("joined_from", filters.joinedFrom);
  set("joined_to", filters.joinedTo);
  set("points_min", filters.pointsMin);
  set("points_max", filters.pointsMax);
  set("spend_min", filters.spendMin);
  set("spend_max", filters.spendMax);
  set("filter", filters.filter);
  if (filters.sort !== DEFAULT_MEMBER_SORT.sort || filters.dir !== DEFAULT_MEMBER_SORT.dir) {
    params.set("sort", filters.sort);
    params.set("dir", filters.dir);
  }
  return params;
}

export interface MemberReportRow {
  id: string;
  name: string | null;
  phone: string | null;
  email: string | null;
  tierName: string | null;
  tierColor: string | null;
  pointsBalance: number;
  totalSpent: number;
  visits: number;
  lastVisitAt: Date | null;
  joinedAt: Date;
  firstStoreId: string | null;
}

const firstStore = sql<string | null>`(SELECT fo.store_id FROM crm_orders fo
  WHERE fo.merchant_id = c.merchant_id AND fo.customer_id = c.id ORDER BY fo.ordered_at, fo.id LIMIT 1)`;
const firstPhone = sql<string | null>`(SELECT i.value FROM crm_identities i
  WHERE i.merchant_id = c.merchant_id AND i.customer_id = c.id AND i.kind = 'phone' ORDER BY i.created_at LIMIT 1)`;
const firstEmail = sql<string | null>`(SELECT i.value FROM crm_identities i
  WHERE i.merchant_id = c.merchant_id AND i.customer_id = c.id AND i.kind = 'email' ORDER BY i.created_at LIMIT 1)`;

/** The balance a member row shows, sorts and filters by: live stamps for a stamp card, else points. */
const memberBalance = (filters: MemberFilters) => (filters.stamps ? liveStampsOf(filters.now ?? new Date()) : sql<string>`c.points_balance`);

/** Customer `c` passes every member filter. The chip is the list's own predicate (`customerFilterCondition`). */
function memberMatches(filters: MemberFilters, merchantId: string) {
  return (eb: CustomerEb) => {
    const and = [];
    const search = customerSearch(filters.search);
    if (search) and.push(search(eb));
    if (filters.filter) and.push(customerFilterCondition(filters.filter, merchantId, filters.now ?? new Date())(eb));
    if (filters.tierId) and.push(eb("c.tier_id", "=", filters.tierId));
    if (filters.storeId) and.push(eb(firstStore, "=", filters.storeId));
    if (filters.joinedFrom) and.push(eb("c.created_at", ">=", wibDayStart(filters.joinedFrom)));
    if (filters.joinedTo) and.push(eb("c.created_at", "<", wibDayEnd(filters.joinedTo)));
    if (filters.pointsMin !== undefined) and.push(eb(memberBalance(filters), ">=", String(filters.pointsMin)));
    if (filters.pointsMax !== undefined) and.push(eb(memberBalance(filters), "<=", String(filters.pointsMax)));
    if (filters.spendMin !== undefined) and.push(eb("c.total_spent", ">=", String(filters.spendMin)));
    if (filters.spendMax !== undefined) and.push(eb("c.total_spent", "<=", String(filters.spendMax)));
    return eb.and(and);
  };
}

function memberOrder(filters: MemberFilters) {
  const dir = sql.raw(filters.dir === "asc" ? "ASC" : "DESC");
  switch (filters.sort) {
    case "name":
      return sql`lower(c.full_name) ${dir} NULLS LAST`;
    case "tier":
      return sql`t.rank ${dir} NULLS LAST`;
    case "points":
      return sql`${memberBalance(filters)} ${dir}`;
    case "spend":
      return sql`c.total_spent ${dir}`;
    case "visits":
      return sql`c.order_count ${dir}`;
    case "joined":
      return sql`c.created_at ${dir}`;
    case "last_visit":
      // Ties as Daftar pelanggan breaks them, so "Unduh daftar" keeps the list's order (review 5588323952).
      return sql`c.last_order_at ${dir} NULLS LAST, c.created_at ${dir}`;
  }
}

function memberBase(db: CrmConn, merchantId: string, filters: MemberFilters, scope: StoreScope) {
  return db
    .selectFrom("crm_customers as c")
    .leftJoin("crm_tiers as t", (join) => join.onRef("t.id", "=", "c.tier_id").onRef("t.merchant_id", "=", "c.merchant_id"))
    .where("c.merchant_id", "=", merchantId)
    .where("c.status", "=", "active")
    // A test customer is in no report or export (ADR-079).
    .where("c.is_test", "=", false)
    .where(customerInScope(scope))
    .where(memberMatches(filters, merchantId));
}

async function memberRows(db: CrmConn, merchantId: string, filters: MemberFilters, scope: StoreScope, limit: number, offset: number): Promise<MemberReportRow[]> {
  const rows = await memberBase(db, merchantId, filters, scope)
    .select([
      "c.id",
      "c.full_name",
      memberBalance(filters).as("points_balance"),
      "c.order_count",
      "c.total_spent",
      "c.last_order_at",
      "c.created_at",
      "t.name as tier_name",
      "t.color as tier_color",
      firstPhone.as("phone"),
      firstEmail.as("email"),
      firstStore.as("first_store_id"),
    ])
    .orderBy(memberOrder(filters))
    .orderBy("c.id")
    .limit(limit)
    .offset(offset)
    .execute();
  return rows.map((row) => ({
    id: row.id,
    name: row.full_name,
    phone: row.phone,
    email: row.email,
    tierName: row.tier_name,
    tierColor: row.tier_color,
    pointsBalance: toInt(row.points_balance),
    totalSpent: toInt(row.total_spent),
    visits: row.order_count,
    lastVisitAt: row.last_order_at,
    joinedAt: row.created_at,
    firstStoreId: row.first_store_id,
  }));
}

export interface ReportPage<T> {
  items: T[];
  total: number;
  page: number;
  pageSize: number;
}

/**
 * One page of the member report. Limited staff see the members who ordered at their stores
 * (ADR-019); a member's points, spend and visits are still their totals at every store.
 */
export async function listMemberReport(
  db: CrmConn,
  merchantId: string,
  filters: MemberFilters,
  options: { scope: StoreScope; page?: number; pageSize?: number },
): Promise<ReportPage<MemberReportRow>> {
  const pageSize = Math.min(Math.max(options.pageSize ?? 25, 1), 100);
  const page = Math.max(options.page ?? 1, 1);
  const [count, items] = await Promise.all([
    memberBase(db, merchantId, filters, options.scope).select((eb) => eb.fn.countAll<string>().as("n")).executeTakeFirstOrThrow(),
    memberRows(db, merchantId, filters, options.scope, pageSize, (page - 1) * pageSize),
  ]);
  return { items, total: toInt(count.n), page, pageSize };
}

/**
 * The name an export writes. A masked export shortens it as kiosk screens do ("Ran***"), since a file
 * travels further than the screen; the full name goes out only with full contact.
 */
function exportName(name: string | null, fullContact: boolean): string | null {
  return fullContact || !name ? name : maskName(name);
}

export interface ExportOptions {
  scope: StoreScope;
  /** Full names, phone numbers and emails; otherwise names are shortened and contact masked. */
  fullContact: boolean;
  storeName: (storeId: string | null) => string;
  /** The balance column's name: "Stempel" for a stamp card, "Poin" otherwise (#601 sweep). */
  unitTitle?: string;
  /** False for a stamp card, which has no levels: the member CSV has no Level column (QA on #604). */
  levels?: boolean;
  /** What each ledger kind is called: "Dapat stempel dari pesanan" for a stamp card (Hermes on #604). */
  kindLabels?: Record<string, string>;
}

/** The member report as CSV, in the order on screen, up to REPORT_EXPORT_LIMIT rows. */
/**
 * The loyalty columns an export writes for the programme's mode: the balance named in its own word,
 * and no Level column for a stamp card, which has no levels (QA and Hermes on #604). The export route
 * and the tests both read it, so the file a merchant downloads is the one the tests check.
 */
export function loyaltyExportColumns(mode: string): Required<Pick<ExportOptions, "unitTitle" | "levels" | "kindLabels">> {
  return { unitTitle: loyaltyWords(mode).title, levels: mode !== "stamps", kindLabels: ledgerLabels(mode) };
}

export async function memberReportCsv(db: CrmConn, merchantId: string, filters: MemberFilters, options: ExportOptions): Promise<{ csv: string; rows: number }> {
  const rows = await memberRows(db, merchantId, filters, options.scope, REPORT_EXPORT_LIMIT, 0);
  const levels = options.levels ?? true;
  const header = ["Nama", "Kontak", ...(levels ? ["Level"] : []), options.unitTitle ?? "Poin", "Total belanja (Rp)", "Kunjungan", "Terakhir datang", "Bergabung", "Cabang pertama"];
  const csv = toCsv(
    header,
    rows.map((r): CsvValue[] => [
      exportName(r.name, options.fullContact),
      reportContact(r.phone, r.email, options.fullContact),
      ...(levels ? [r.tierName] : []),
      r.pointsBalance,
      r.totalSpent,
      r.visits,
      wibDateTime(r.lastVisitAt),
      wibDateTime(r.joinedAt),
      options.storeName(r.firstStoreId),
    ]),
  );
  return { csv, rows: rows.length };
}

// ---------------------------------------------------------------- Points report

export const LEDGER_KINDS = ["earn", "bonus", "restore", "redeem", "expire", "adjust", "reverse"] as const;
export type LedgerKind = (typeof LEDGER_KINDS)[number];
const isLedgerKind = (kind: string): kind is LedgerKind => (LEDGER_KINDS as readonly string[]).includes(kind);

export interface PointsFilters {
  /** First and last day of the period on the Jakarta calendar, both included. */
  from: string;
  to: string;
  kind?: LedgerKind;
  /** Name, phone or email of the member. */
  search?: string;
  /** One member, from a link on the member report. */
  customerId?: string;
}

/** Defaults to the last 30 days; a period longer than a year keeps its last 366 days. */
export function parsePointsFilters(params: ReportParams, now = new Date()): PointsFilters {
  const today = toWibDay(now);
  let to = parseDay(read(params, "to")) ?? today;
  let from = parseDay(read(params, "from")) ?? toWibDay(new Date(wibDayStart(to).getTime() - 29 * DAY_MS));
  if (from > to) [from, to] = [to, from];
  const earliest = toWibDay(new Date(wibDayStart(to).getTime() - (MAX_PERIOD_DAYS - 1) * DAY_MS));
  if (from < earliest) from = earliest;
  return {
    from,
    to,
    kind: LEDGER_KINDS.find((k) => k === read(params, "kind")),
    search: parseSearch(read(params, "q")),
    customerId: parseId(read(params, "member")),
  };
}

export function pointsFilterParams(filters: PointsFilters): URLSearchParams {
  const params = new URLSearchParams({ from: filters.from, to: filters.to });
  if (filters.kind) params.set("kind", filters.kind);
  if (filters.search) params.set("q", filters.search);
  if (filters.customerId) params.set("member", filters.customerId);
  return params;
}

function pointsMemberMatches(filters: PointsFilters, scope: StoreScope) {
  return (eb: CustomerEb) => {
    // A test customer's points are in no report or export (ADR-079).
    const and = [customerInScope(scope)(eb), eb("c.is_test", "=", false)];
    const search = customerSearch(filters.search);
    if (search) and.push(search(eb));
    if (filters.customerId) and.push(eb("c.id", "=", filters.customerId));
    return eb.and(and);
  };
}

interface KindTotal {
  /** Signed sum, as the ledger shows it: redeem, expire and reverse are negative. */
  points: number;
  transactions: number;
}

export interface PointsSummary {
  /** Points the matching members hold now, not at the end of the period. */
  outstanding: number;
  /** What those points are worth in rupiah; null while the merchant has no points programme yet, and for a stamp card, whose stamp has no rupiah value (ADR-075). */
  outstandingValue: number | null;
  membersWithPoints: number;
  /** Posted transactions in the period per kind, with the ledger's filters, kind included. */
  byKind: Record<LedgerKind, KindTotal>;
  /** earn + bonus. */
  earned: number;
  /** Points redeemed, net of points given back (restore), and 0 rather than negative, as on the overview. */
  redeemed: number;
  expired: number;
  /** Staff adjustments, net: positive when staff added more than they took. */
  adjusted: number;
  /** Points taken back after a cancelled or refunded order. */
  reversed: number;
}

/**
 * Point totals for exactly the transactions the ledger lists with the same filters: posted, by
 * creation time, the matching members (search and member id included), and only `filters.kind` when
 * one is chosen, the other kinds then being 0. Outstanding points are the matching members' balances
 * now, whatever the kind. Read-only: a merchant without a programme row gets no rupiah value instead
 * of a new row.
 */
export async function pointsSummary(db: CrmConn, merchantId: string, filters: PointsFilters, scope: StoreScope, now = new Date()): Promise<PointsSummary> {
  const members = pointsMemberMatches(filters, scope);
  let flowsQuery = db
    .selectFrom("crm_point_transactions as t")
    .innerJoin("crm_customers as c", (join) => join.onRef("c.id", "=", "t.customer_id").onRef("c.merchant_id", "=", "t.merchant_id"))
    .select(["t.kind", sql<string>`sum(t.points)`.as("points"), sql<string>`count(*)`.as("n")])
    .where("t.merchant_id", "=", merchantId)
    .where("t.status", "=", "posted")
    .where("t.created_at", ">=", wibDayStart(filters.from))
    .where("t.created_at", "<", wibDayEnd(filters.to))
    .where(members)
    .groupBy("t.kind");
  if (filters.kind) flowsQuery = flowsQuery.where("t.kind", "=", filters.kind);
  // "Stempel beredar" counts live stamps, as every stamp screen does (`liveStampsOf`, #601). Both sums are
  // read with the programme, in one round, and the programme's mode picks one (Hermes on #609).
  const live = liveStampsOf(now);
  const [program, held, flows] = await Promise.all([
    readProgram(db, merchantId),
    db
      .selectFrom("crm_customers as c")
      .select([
        sql<string>`coalesce(sum(c.points_balance), 0)`.as("cached_points"),
        sql<string>`count(*) filter (where c.points_balance > 0)`.as("cached_members"),
        sql<string>`coalesce(sum(${live}), 0)`.as("live_points"),
        sql<string>`count(*) filter (where ${live} > 0)`.as("live_members"),
      ])
      .where("c.merchant_id", "=", merchantId)
      .where("c.status", "=", "active")
      .where(members)
      .executeTakeFirstOrThrow(),
    flowsQuery.execute(),
  ]);
  const stamps = program?.mode === "stamps";
  const heldPoints = stamps ? held.live_points : held.cached_points;
  const heldMembers = stamps ? held.live_members : held.cached_members;
  const byKind = Object.fromEntries(LEDGER_KINDS.map((kind) => [kind, { points: 0, transactions: 0 }])) as Record<LedgerKind, KindTotal>;
  for (const row of flows) {
    // The table's CHECK allows only these kinds; a new one is a schema change this report must learn.
    if (!isLedgerKind(row.kind)) throw new Error(`Unknown point transaction kind: ${row.kind}`);
    byKind[row.kind] = { points: toInt(row.points), transactions: toInt(row.n) };
  }
  const outstanding = toInt(heldPoints);
  return {
    outstanding,
    outstandingValue: program && !stamps ? outstanding * program.pointValue : null,
    membersWithPoints: toInt(heldMembers),
    byKind,
    earned: byKind.earn.points + byKind.bonus.points,
    // As the CRM overview counts it: never below 0, even when more came back than went out.
    // 0 - x, not -x: a period with no debits must show 0, never -0.
    redeemed: Math.max(0, 0 - byKind.redeem.points - byKind.restore.points),
    expired: 0 - byKind.expire.points,
    adjusted: byKind.adjust.points,
    reversed: 0 - byKind.reverse.points,
  };
}

export interface LedgerReportRow {
  id: string;
  createdAt: Date;
  kind: string;
  points: number;
  note: string | null;
  customerId: string;
  name: string | null;
  phone: string | null;
  email: string | null;
  orderNo: string | null;
  storeId: string | null;
}

function ledgerBase(db: CrmConn, merchantId: string, filters: PointsFilters, scope: StoreScope) {
  let query = db
    .selectFrom("crm_point_transactions as t")
    .innerJoin("crm_customers as c", (join) => join.onRef("c.id", "=", "t.customer_id").onRef("c.merchant_id", "=", "t.merchant_id"))
    .leftJoin("crm_orders as o", (join) => join.onRef("o.id", "=", "t.crm_order_id").onRef("o.merchant_id", "=", "t.merchant_id"))
    .where("t.merchant_id", "=", merchantId)
    // Held redemptions may still be released and released ones never happened; the ledger is what stands.
    .where("t.status", "=", "posted")
    .where("t.created_at", ">=", wibDayStart(filters.from))
    .where("t.created_at", "<", wibDayEnd(filters.to))
    .where(pointsMemberMatches(filters, scope));
  if (filters.kind) query = query.where("t.kind", "=", filters.kind);
  return query;
}

async function ledgerRows(db: CrmConn, merchantId: string, filters: PointsFilters, scope: StoreScope, limit: number, offset: number): Promise<LedgerReportRow[]> {
  const rows = await ledgerBase(db, merchantId, filters, scope)
    .select([
      "t.id",
      "t.created_at",
      "t.kind",
      "t.points",
      "t.note",
      "c.id as customer_id",
      "c.full_name",
      firstPhone.as("phone"),
      firstEmail.as("email"),
      "o.order_no",
      "o.store_id",
    ])
    .orderBy("t.created_at", "desc")
    .orderBy("t.id")
    .limit(limit)
    .offset(offset)
    .execute();
  return rows.map((row) => ({
    id: row.id,
    createdAt: row.created_at,
    kind: row.kind,
    points: row.points,
    note: row.note,
    customerId: row.customer_id,
    name: row.full_name,
    phone: row.phone,
    email: row.email,
    orderNo: row.order_no,
    storeId: row.store_id,
  }));
}

/** One page of posted point transactions in the period, newest first. */
export async function listPointLedger(
  db: CrmConn,
  merchantId: string,
  filters: PointsFilters,
  options: { scope: StoreScope; page?: number; pageSize?: number },
): Promise<ReportPage<LedgerReportRow>> {
  const pageSize = Math.min(Math.max(options.pageSize ?? 25, 1), 100);
  const page = Math.max(options.page ?? 1, 1);
  const [count, items] = await Promise.all([
    ledgerBase(db, merchantId, filters, options.scope).select((eb) => eb.fn.countAll<string>().as("n")).executeTakeFirstOrThrow(),
    ledgerRows(db, merchantId, filters, options.scope, pageSize, (page - 1) * pageSize),
  ]);
  return { items, total: toInt(count.n), page, pageSize };
}

/** The point ledger as CSV, newest first, up to REPORT_EXPORT_LIMIT rows. */
export async function pointLedgerCsv(db: CrmConn, merchantId: string, filters: PointsFilters, options: ExportOptions): Promise<{ csv: string; rows: number }> {
  const rows = await ledgerRows(db, merchantId, filters, options.scope, REPORT_EXPORT_LIMIT, 0);
  const header = ["Waktu", "Nama", "Kontak", "Jenis", options.unitTitle ?? "Poin", "No. pesanan", "Cabang", "Catatan"];
  const csv = toCsv(
    header,
    rows.map((r): CsvValue[] => [
      wibDateTime(r.createdAt),
      exportName(r.name, options.fullContact),
      reportContact(r.phone, r.email, options.fullContact),
      (options.kindLabels ?? ledgerLabels("points"))[r.kind] ?? r.kind,
      r.points,
      r.orderNo,
      r.storeId ? options.storeName(r.storeId) : "",
      r.note,
    ]),
  );
  return { csv, rows: rows.length };
}
