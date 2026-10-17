import { sql, type Kysely } from "kysely";
import {
  BASELINE_DAYS,
  DEFAULT_THRESHOLDS,
  LABEL_LOOKBACK_DAYS,
  LABELS,
  relaxedSignals,
  RULES_VERSION,
  scoreShift,
  SIGNAL_RULES,
  SIGNALS,
  signalValue,
  type AnomalyLabel,
  type Baselines,
  type Reason,
  type ShiftMetrics,
  type Signal,
  type Thresholds,
} from "@/lib/anomaly/rules";
import type { DB, Json } from "@/server/db/types";
import { captureServerError } from "@/server/telemetry/posthog";

/*
 * Cashier shift anomalies (ADR-053). A closed shift is scored from Counter's own rows: dishes voided
 * after their kitchen ticket, bill or receipt was printed, manual discounts, and the cash count. Each
 * shift's numbers are stored, so the next shift's history is a read of `shift_anomalies` rather than
 * a recount of 28 days of orders. Shifts are scored oldest first, so their history is already there.
 */

export class AnomalyError extends Error {
  /** The form field the error is about, when there is one. */
  constructor(message: string, readonly field?: string) {
    super(message);
  }
}

/** Where a query may look: one merchant, and the stores the viewer may manage (null = all). */
export interface AnomalyScope {
  merchantId: string;
  storeIds: readonly string[] | null;
}

const storeLimit = (column: string, storeIds: readonly string[] | null) =>
  storeIds === null ? sql`true` : storeIds.length ? sql`${sql.ref(column)} = ANY(${[...storeIds]}::uuid[])` : sql`false`;

interface ShiftRow {
  id: string;
  store_id: string;
  merchant_id: string;
  opened_by: string;
  business_date: string;
  closed_at: Date;
  cash_difference: string | null;
}

export interface VoidedItem {
  shiftId: string;
  orderId: string;
  orderNo: string;
  name: string;
  qty: number;
  /** The dish and its customizations, rupiah. */
  value: number;
  reason: string | null;
  voidedAt: Date;
  voidedBy: string | null;
  /** A guest's order (QR) the cashier voided during the shift; it has no shift of its own. */
  guestOrder: boolean;
}

/**
 * Dishes voided after printing, for a batch of shifts. A dish counts when its kitchen ticket was sent,
 * or a bill or receipt of its order was printed, before the void. The order belongs to the shift; a
 * guest order (no shift) counts for the shift whose cashier voided it while the shift was open.
 */
async function voidedAfterPrint(db: Kysely<DB>, shiftIds: readonly string[]): Promise<VoidedItem[]> {
  if (shiftIds.length === 0) return [];
  const { rows } = await sql<{
    shift_id: string; order_id: string; order_no: string; name: string; qty: number; value: string;
    reason: string | null; voided_at: Date; voided_by: string | null; guest_order: boolean;
  }>`
    WITH RECURSIVE roots AS (
      SELECT s.id AS shift_id, oi.id, o.id AS order_id, o.order_no, oi.name_snapshot AS name, oi.qty,
             oi.void_reason AS reason, oi.voided_at, u.full_name AS voided_by, (o.shift_id IS NULL) AS guest_order
      FROM cashier_shifts s
      JOIN orders o ON o.store_id = s.store_id
       AND (o.shift_id = s.id OR (o.shift_id IS NULL AND o.business_date BETWEEN s.business_date AND s.business_date + 1))
      JOIN order_items oi ON oi.order_id = o.id AND oi.depth = 0 AND oi.voided_at IS NOT NULL
      LEFT JOIN memberships m ON m.id = oi.voided_by
      LEFT JOIN users u ON u.id = m.user_id
      WHERE s.id = ANY(${[...shiftIds]}::uuid[])
        AND (o.shift_id = s.id OR (oi.voided_by = s.opened_by AND oi.voided_at BETWEEN s.opened_at AND s.closed_at))
        AND (oi.kitchen_printed_at <= oi.voided_at
             OR EXISTS (SELECT 1 FROM print_jobs pj
                        WHERE pj.order_id = o.id AND pj.type IN ('receipt','bill') AND pj.status = 'printed'
                          AND pj.printed_at <= oi.voided_at))
    ), tree AS (
      SELECT id AS root_id, id FROM roots
      UNION ALL
      SELECT t.root_id, c.id FROM order_items c JOIN tree t ON c.parent_order_item_id = t.id
    )
    SELECT r.shift_id, r.order_id, r.order_no, r.name, r.qty, r.reason, r.voided_at, r.voided_by, r.guest_order,
           (SELECT sum(oi.line_total) FROM tree JOIN order_items oi ON oi.id = tree.id WHERE tree.root_id = r.id)::text AS value
    FROM roots r
    ORDER BY r.voided_at, r.id`.execute(db);
  return rows.map((r) => ({
    shiftId: r.shift_id,
    orderId: r.order_id,
    orderNo: r.order_no,
    name: r.name,
    qty: r.qty,
    value: Number(r.value),
    reason: r.reason,
    voidedAt: r.voided_at,
    voidedBy: r.voided_by,
    guestOrder: r.guest_order,
  }));
}

export interface ManualDiscount {
  shiftId: string;
  orderId: string;
  orderNo: string;
  name: string;
  amount: number;
  reason: string | null;
  appliedBy: string | null;
}

/**
 * Discounts a person typed on the shift's orders that were not cancelled: not a promo (ADR-044) and
 * not a member voucher (ADR-035). `order_discounts` has no time, so a discount on a guest order is
 * not tied to a shift (a known gap, see the plan).
 */
async function manualDiscounts(db: Kysely<DB>, shiftIds: readonly string[]): Promise<ManualDiscount[]> {
  if (shiftIds.length === 0) return [];
  const rows = await db
    .selectFrom("order_discounts as d")
    .innerJoin("orders as o", "o.id", "d.order_id")
    .leftJoin("memberships as m", "m.id", "d.applied_by")
    .leftJoin("users as u", "u.id", "m.user_id")
    .select(["o.shift_id", "o.id as order_id", "o.order_no", "d.name", "d.amount", "d.reason", "u.full_name"])
    .where("o.shift_id", "in", [...shiftIds])
    .where("o.status", "<>", "cancelled")
    .where("d.applied_by", "is not", null)
    .where("d.promotion_id", "is", null)
    .where("d.crm_voucher_redemption_id", "is", null)
    .orderBy("o.order_no")
    .orderBy("d.id")
    .execute();
  return rows.map((r) => ({
    shiftId: r.shift_id!,
    orderId: r.order_id,
    orderNo: r.order_no,
    name: r.name,
    amount: Number(r.amount),
    reason: r.reason,
    appliedBy: r.full_name,
  }));
}

async function shiftMetrics(db: Kysely<DB>, shifts: readonly ShiftRow[]): Promise<Map<string, ShiftMetrics>> {
  const ids = shifts.map((s) => s.id);
  const [sales, voids, discounts] = await Promise.all([
    sql<{ shift_id: string; rung_up: string; subtotal: string }>`
      SELECT o.shift_id,
             coalesce((SELECT sum(oi.line_total) FROM order_items oi JOIN orders x ON x.id = oi.order_id WHERE x.shift_id = o.shift_id), 0)::text AS rung_up,
             coalesce(sum(o.subtotal) FILTER (WHERE o.status <> 'cancelled'), 0)::text AS subtotal
      FROM orders o WHERE o.shift_id = ANY(${ids}::uuid[]) GROUP BY o.shift_id`.execute(db),
    voidedAfterPrint(db, ids),
    manualDiscounts(db, ids),
  ]);
  const bySales = new Map(sales.rows.map((r) => [r.shift_id, r]));
  const out = new Map<string, ShiftMetrics>();
  for (const shift of shifts) {
    const v = voids.filter((row) => row.shiftId === shift.id);
    const d = discounts.filter((row) => row.shiftId === shift.id);
    const voidValue = v.reduce((sum, row) => sum + row.value, 0);
    // A guest order's voided dish is not in the shift's own orders; add it so the rate stays a share.
    const guestVoids = v.filter((row) => row.guestOrder).reduce((sum, row) => sum + row.value, 0);
    out.set(shift.id, {
      rungUp: Number(bySales.get(shift.id)?.rung_up ?? 0) + guestVoids,
      subtotal: Number(bySales.get(shift.id)?.subtotal ?? 0),
      voidAfterPrintCount: v.length,
      voidAfterPrintValue: voidValue,
      manualDiscountCount: d.length,
      manualDiscountValue: d.reduce((sum, row) => sum + row.amount, 0),
      cashDifference: shift.cash_difference === null ? null : Number(shift.cash_difference),
    });
  }
  return out;
}

const signalsOf = (reasons: Json): Signal[] =>
  Array.isArray(reasons)
    ? reasons.flatMap((r) => (r && typeof r === "object" && !Array.isArray(r) && SIGNALS.includes(r.signal as Signal) ? [r.signal as Signal] : []))
    : [];

/** The store's earlier shifts (28 business days) and the owner's recent labels, for one shift. */
async function history(db: Kysely<DB>, shift: ShiftRow) {
  const [earlier, labelled] = await Promise.all([
    db
      .selectFrom("shift_anomalies")
      .select(["cashier_id", "metrics"])
      .where("merchant_id", "=", shift.merchant_id)
      .where("store_id", "=", shift.store_id)
      .where("shift_id", "<>", shift.id)
      .where("closed_at", "<", shift.closed_at)
      .where(sql<boolean>`business_date >= ${shift.business_date}::date - ${BASELINE_DAYS}::int`)
      // A shift the owner wants checked is not what normal looks like.
      .where((eb) => eb.or([eb("label", "is", null), eb("label", "<>", "perlu_dicek")]))
      .execute(),
    db
      .selectFrom("shift_anomalies")
      .select(["label", "reasons"])
      .where("merchant_id", "=", shift.merchant_id)
      .where("store_id", "=", shift.store_id)
      .where("shift_id", "<>", shift.id)
      .where("label", "is not", null)
      .where(sql<boolean>`business_date BETWEEN ${shift.business_date}::date - ${LABEL_LOOKBACK_DAYS}::int AND ${shift.business_date}::date`)
      .execute(),
  ]);
  const baselines = {} as Baselines;
  for (const signal of SIGNALS) {
    const values = (rows: typeof earlier) =>
      rows.map((row) => signalValue(signal, row.metrics as unknown as ShiftMetrics)).filter((v): v is number => v !== null);
    baselines[signal] = { store: values(earlier), cashier: values(earlier.filter((row) => row.cashier_id === shift.opened_by)) };
  }
  const relaxed = relaxedSignals(labelled.map((row) => ({ label: row.label as AnomalyLabel, signals: signalsOf(row.reasons) })));
  return { baselines, relaxed };
}

/** Scores closed shifts of one merchant and stores the result; a recompute keeps the owner's label. */
export async function scoreShifts(db: Kysely<DB>, merchantId: string, shiftIds: readonly string[], now = new Date()): Promise<number> {
  if (shiftIds.length === 0) return 0;
  const shifts = await db
    .selectFrom("cashier_shifts as s")
    .innerJoin("stores as st", "st.id", "s.store_id")
    .select([
      "s.id",
      "s.store_id",
      "st.merchant_id",
      "s.opened_by",
      sql<string>`s.business_date::text`.as("business_date"),
      sql<Date>`s.closed_at`.as("closed_at"),
      sql<string | null>`s.cash_difference::text`.as("cash_difference"),
    ])
    .where("s.id", "in", [...shiftIds])
    .where("st.merchant_id", "=", merchantId)
    .where("s.status", "=", "closed")
    .where("s.closed_at", "is not", null)
    .orderBy("s.closed_at")
    .orderBy("s.id")
    .execute();
  const [metrics, thresholds] = await Promise.all([shiftMetrics(db, shifts), merchantThresholds(db, merchantId)]);
  for (const shift of shifts) {
    const m = metrics.get(shift.id)!;
    const { baselines, relaxed } = await history(db, shift);
    const result = scoreShift(m, baselines, relaxed, thresholds);
    const row = {
      metrics: JSON.stringify(m) as unknown as Json,
      reasons: JSON.stringify(result.reasons) as unknown as Json,
      score: result.score,
      flagged: result.flagged,
      rules_version: RULES_VERSION,
      computed_at: now,
      business_date: shift.business_date,
      closed_at: shift.closed_at,
    };
    await db
      .insertInto("shift_anomalies")
      .values({ shift_id: shift.id, merchant_id: shift.merchant_id, store_id: shift.store_id, cashier_id: shift.opened_by, ...row })
      .onConflict((oc) => oc.column("shift_id").doUpdateSet(row))
      .execute();
  }
  return shifts.length;
}

/**
 * Scores a shift that was just closed (or recounted) inside Counter's command transaction. The close
 * must not fail because of this: an error rolls back to the savepoint, goes to Sentry, and the shift
 * is scored later by `refreshShiftAnomalies`.
 */
export async function scoreClosedShiftSafely(db: Kysely<DB>, merchantId: string, shiftId: string, now = new Date()): Promise<void> {
  if (db.isTransaction) await sql`savepoint shift_anomaly`.execute(db);
  try {
    await scoreShifts(db, merchantId, [shiftId], now);
    if (db.isTransaction) await sql`release savepoint shift_anomaly`.execute(db);
  } catch (error) {
    if (db.isTransaction) await sql`rollback to savepoint shift_anomaly`.execute(db);
    captureServerError(error, { service: "counter", tags: { area: "shift_anomaly", merchant_id: merchantId, shift_id: shiftId } });
  }
}

/**
 * Scores closed shifts between two business dates, and the 28 days before them for their history:
 * only shifts without a row, or every one with `recompute`. Oldest first. Returns how many it scored.
 */
export async function refreshShiftAnomalies(
  db: Kysely<DB>,
  input: AnomalyScope & { from: string; to: string; recompute?: boolean; limit?: number; now?: Date },
): Promise<number> {
  const rows = await db
    .selectFrom("cashier_shifts as s")
    .innerJoin("stores as st", "st.id", "s.store_id")
    .leftJoin("shift_anomalies as a", "a.shift_id", "s.id")
    .select("s.id")
    .where("st.merchant_id", "=", input.merchantId)
    .where(sql<boolean>`${storeLimit("s.store_id", input.storeIds)}`)
    .where("s.status", "=", "closed")
    .where(sql<boolean>`s.business_date BETWEEN ${input.from}::date - ${BASELINE_DAYS}::int AND ${input.to}::date`)
    .$if(!input.recompute, (q) => q.where("a.shift_id", "is", null))
    .orderBy("s.closed_at")
    .orderBy("s.id")
    .limit(input.limit ?? 1000)
    .execute();
  const ids = rows.map((r) => r.id);
  let scored = 0;
  for (let i = 0; i < ids.length; i += 100) scored += await scoreShifts(db, input.merchantId, ids.slice(i, i + 100), input.now);
  return scored;
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "Mei", "Jun", "Jul", "Agu", "Sep", "Okt", "Nov", "Des"];
/** "2026-10-16" as "16 Okt". */
export const shortDate = (date: string) => `${Number(date.slice(8, 10))} ${MONTHS[Number(date.slice(5, 7)) - 1]}`;

export interface FlaggedShift {
  shiftId: string;
  storeId: string;
  storeName: string;
  businessDate: string;
  /** The cashier: Studio shows the name only to the owner and that store's manager; never in WhatsApp. */
  cashierId: string;
  cashierName: string;
  score: number;
  label: AnomalyLabel | null;
  /** One neutral line without the cashier's name, for the daily WhatsApp summary (#153). */
  summary: string;
  reasons: { signal: Signal; text: string }[];
}

/**
 * Flagged shifts between two business dates, highest score first. Shifts in the range not scored yet
 * are scored first. No permission check: Studio checks `report.read` before calling, and the daily
 * summary (#153) decides who receives it.
 */
export async function listFlaggedShifts(db: Kysely<DB>, input: AnomalyScope & { from: string; to: string }): Promise<FlaggedShift[]> {
  await refreshShiftAnomalies(db, input);
  const rows = await db
    .selectFrom("shift_anomalies as a")
    .innerJoin("stores as st", (join) => join.onRef("st.id", "=", "a.store_id").onRef("st.merchant_id", "=", "a.merchant_id"))
    .innerJoin("memberships as m", "m.id", "a.cashier_id")
    .innerJoin("users as u", "u.id", "m.user_id")
    .innerJoin("cashier_shifts as s", "s.id", "a.shift_id")
    .select([
      "a.shift_id", "a.store_id", "st.name as store_name", sql<string>`a.business_date::text`.as("business_date"), "a.cashier_id", "u.full_name",
      "a.score", "a.label", "a.reasons", sql<string>`to_char(s.opened_at AT TIME ZONE st.timezone, 'HH24.MI')`.as("opened_local"),
    ])
    .where("a.merchant_id", "=", input.merchantId)
    .where(sql<boolean>`${storeLimit("a.store_id", input.storeIds)}`)
    .where(sql<boolean>`a.business_date BETWEEN ${input.from}::date AND ${input.to}::date`)
    .where("a.flagged", "=", true)
    .orderBy("a.score", "desc")
    .orderBy("a.business_date", "desc")
    .orderBy("a.shift_id")
    .execute();
  return rows.map((row) => {
    const reasons = row.reasons as unknown as Reason[];
    const cashierName = row.full_name ?? "Kasir";
    return {
      shiftId: row.shift_id,
      storeId: row.store_id,
      storeName: row.store_name,
      businessDate: row.business_date,
      cashierId: row.cashier_id,
      cashierName,
      score: row.score,
      label: row.label as AnomalyLabel | null,
      summary: `${row.store_name}, shift ${shortDate(row.business_date)} ${row.opened_local}: ${reasons.map((r) => r.short).join("; ")}`,
      reasons: reasons.map((r) => ({ signal: r.signal, text: r.text })),
    };
  });
}

/** One scored shift with the transactions behind its reasons. Null when outside the scope. */
export async function shiftAnomalyDetail(db: Kysely<DB>, scope: AnomalyScope, shiftId: string) {
  const row = await db
    .selectFrom("shift_anomalies as a")
    .innerJoin("cashier_shifts as s", "s.id", "a.shift_id")
    .innerJoin("stores as st", (join) => join.onRef("st.id", "=", "a.store_id").onRef("st.merchant_id", "=", "a.merchant_id"))
    .innerJoin("memberships as m", "m.id", "a.cashier_id")
    .innerJoin("users as u", "u.id", "m.user_id")
    .leftJoin("memberships as lm", "lm.id", "a.labeled_by")
    .leftJoin("users as lu", "lu.id", "lm.user_id")
    .select([
      "a.shift_id", "a.store_id", "a.cashier_id", "st.name as store_name", "st.timezone", "u.full_name as cashier_name",
      sql<string>`a.business_date::text`.as("business_date"), "a.score", "a.flagged", "a.label", "a.labeled_at",
      "lu.full_name as labeled_by_name", "a.reasons", "a.metrics", "s.opened_at", "s.closed_at", "s.opening_cash",
      "s.expected_cash", "s.counted_cash", "s.cash_difference",
    ])
    .where("a.shift_id", "=", shiftId)
    .where("a.merchant_id", "=", scope.merchantId)
    .where(sql<boolean>`${storeLimit("a.store_id", scope.storeIds)}`)
    .executeTakeFirst();
  if (!row) return null;
  const [voids, discounts, movements] = await Promise.all([
    voidedAfterPrint(db, [shiftId]),
    manualDiscounts(db, [shiftId]),
    db.selectFrom("cash_movements").select(["type", "amount", "reason", "created_at"]).where("shift_id", "=", shiftId).orderBy("created_at").execute(),
  ]);
  const n = (value: string | number | bigint | null) => (value === null ? null : Number(value));
  return {
    shiftId: row.shift_id,
    storeId: row.store_id,
    storeName: row.store_name,
    timezone: row.timezone,
    cashierId: row.cashier_id,
    cashierName: row.cashier_name ?? "Kasir",
    businessDate: row.business_date,
    score: row.score,
    flagged: row.flagged,
    label: row.label as AnomalyLabel | null,
    labeledAt: row.labeled_at,
    labeledByName: row.labeled_by_name,
    reasons: row.reasons as unknown as Reason[],
    metrics: row.metrics as unknown as ShiftMetrics,
    openedAt: row.opened_at,
    closedAt: row.closed_at,
    cash: { opening: Number(row.opening_cash), expected: n(row.expected_cash), counted: n(row.counted_cash), difference: n(row.cash_difference) },
    voids,
    discounts,
    movements: movements.map((m) => ({ type: m.type, amount: Number(m.amount), reason: m.reason, createdAt: m.created_at })),
  };
}

export type ShiftAnomalyDetail = NonNullable<Awaited<ReturnType<typeof shiftAnomalyDetail>>>;

export interface LabelActor extends AnomalyScope {
  membershipId: string | null;
  /** `staff.manage`: the owner-level permission. */
  canLabel: boolean;
}

export function parseLabel(value: unknown): AnomalyLabel | null {
  if (value === "" || value === null || value === undefined) return null;
  if (typeof value === "string" && (LABELS as readonly string[]).includes(value)) return value as AnomalyLabel;
  throw new AnomalyError("Label tidak dikenal.");
}

/** The owner's "wajar" / "perlu dicek" on a scored shift, or null to clear it. Nobody labels their own shift. */
export async function labelShift(db: Kysely<DB>, actor: LabelActor, shiftId: string, label: AnomalyLabel | null, now = new Date()) {
  if (!actor.canLabel || !actor.membershipId) throw new AnomalyError("Akun Anda tidak punya izin menilai shift.");
  const row = await db
    .selectFrom("shift_anomalies")
    .select(["shift_id", "cashier_id"])
    .where("shift_id", "=", shiftId)
    .where("merchant_id", "=", actor.merchantId)
    .where(sql<boolean>`${storeLimit("store_id", actor.storeIds)}`)
    .executeTakeFirst();
  if (!row) throw new AnomalyError("Shift tidak ditemukan.");
  if (row.cashier_id === actor.membershipId) throw new AnomalyError("Shift Anda sendiri dinilai oleh orang lain.");
  await db
    .updateTable("shift_anomalies")
    .set(label ? { label, labeled_by: actor.membershipId, labeled_at: now } : { label: null, labeled_by: null, labeled_at: null })
    .where("shift_id", "=", shiftId)
    .where("merchant_id", "=", actor.merchantId)
    .execute();
}

// ---------------------------------------------------------------- Warning thresholds

/** The merchant's warning thresholds: the latest change per signal, or the default. */
export async function merchantThresholds(db: Kysely<DB>, merchantId: string): Promise<Thresholds> {
  const rows = await db
    .selectFrom("shift_anomaly_threshold_changes")
    .select(["signal", "value"])
    .distinctOn("signal")
    .where("merchant_id", "=", merchantId)
    .orderBy("signal")
    .orderBy("id", "desc")
    .execute();
  const out = { ...DEFAULT_THRESHOLDS };
  for (const row of rows) if (SIGNALS.includes(row.signal as Signal) && row.value !== null) out[row.signal as Signal] = Number(row.value);
  return out;
}

export interface ThresholdChange {
  signal: Signal;
  /** The value from then on; null when it went back to the default. */
  value: number | null;
  previous: number;
  changedByName: string | null;
  changedAt: Date;
}

/** The panel in Studio: each signal's value, whether the merchant changed it, and the last changes. */
export async function thresholdPanel(db: Kysely<DB>, merchantId: string) {
  const [values, history] = await Promise.all([
    merchantThresholds(db, merchantId),
    db
      .selectFrom("shift_anomaly_threshold_changes as c")
      .innerJoin("memberships as m", "m.id", "c.changed_by")
      .innerJoin("users as u", "u.id", "m.user_id")
      .select(["c.signal", "c.value", "c.previous", "u.full_name", "c.changed_at"])
      .where("c.merchant_id", "=", merchantId)
      .orderBy("c.id", "desc")
      .limit(10)
      .execute(),
  ]);
  return {
    values,
    changed: Object.fromEntries(SIGNALS.map((signal) => [signal, values[signal] !== DEFAULT_THRESHOLDS[signal]])) as Record<Signal, boolean>,
    history: history.map(
      (row): ThresholdChange => ({
        signal: row.signal as Signal,
        value: row.value === null ? null : Number(row.value),
        previous: Number(row.previous),
        changedByName: row.full_name,
        changedAt: row.changed_at,
      }),
    ),
  };
}

/** Reads one threshold from a form: whole items or rupiah within the signal's range. */
export function parseThreshold(signal: Signal, value: unknown): number {
  const rule = SIGNAL_RULES[signal];
  const raw = typeof value === "string" ? value.trim() : "";
  // Rupiah may be typed with thousand dots ("100.000"); an item count is a plain whole number.
  const text = rule.unit === "rupiah" && /^\d{1,3}(\.\d{3})+$/.test(raw) ? raw.replaceAll(".", "") : raw;
  const n = /^\d{1,10}$/.test(text) ? Number(text) : NaN;
  if (!Number.isSafeInteger(n) || n < rule.min || n > rule.max) {
    throw new AnomalyError(
      rule.unit === "count" ? `Isi jumlah item ${rule.min} sampai ${rule.max}.` : `Isi rupiah ${rule.min.toLocaleString("id-ID")} sampai ${rule.max.toLocaleString("id-ID")}.`,
    );
  }
  return n;
}

/**
 * Changes the merchant's thresholds (null = back to the default) and records each change. Only
 * values that differ from the one in force are written, so saving the same form twice adds nothing.
 * Returns the signals that changed.
 */
export async function setThresholds(
  db: Kysely<DB>,
  actor: Pick<LabelActor, "merchantId" | "membershipId" | "canLabel">,
  next: Partial<Record<Signal, number | null>>,
  now = new Date(),
): Promise<Signal[]> {
  if (!actor.canLabel || !actor.membershipId) throw new AnomalyError("Akun Anda tidak punya izin mengubah ambang peringatan.");
  const run = async (trx: Kysely<DB>) => {
    // Two owners saving at once: one after the other, so each "from" is the value really in force.
    await sql`SELECT pg_advisory_xact_lock(hashtextextended(${`anomaly-thresholds:${actor.merchantId}`}, 0))`.execute(trx);
    const current = await merchantThresholds(trx, actor.merchantId);
    const changed: Signal[] = [];
    for (const signal of SIGNALS) {
      if (!(signal in next)) continue;
      const value = next[signal] ?? null;
      if ((value ?? DEFAULT_THRESHOLDS[signal]) === current[signal]) continue;
      await trx
        .insertInto("shift_anomaly_threshold_changes")
        .values({ merchant_id: actor.merchantId, signal, value, previous: current[signal], changed_by: actor.membershipId!, changed_at: now })
        .execute();
      changed.push(signal);
    }
    return changed;
  };
  return db.isTransaction ? run(db) : db.transaction().execute(run);
}
