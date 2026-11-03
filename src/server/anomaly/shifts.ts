import { sql, type Kysely, type RawBuilder } from "kysely";
import {
  BASELINE_DAYS,
  MEMBER_REDEEM_REPEAT_AT,
  NUMBER_EARN_REPEAT_AT,
  DEFAULT_THRESHOLDS,
  LABEL_LOOKBACK_DAYS,
  LABELS,
  relaxedSignals,
  RULES_VERSION,
  scoreShift,
  SIGNAL_RULES,
  SIGNALS,
  signalValue,
  THRESHOLD_SIGNALS,
  type AnomalyLabel,
  type Baselines,
  type Reason,
  type ShiftMetrics,
  type Signal,
  type Thresholds,
  type ThresholdSignal,
} from "@/lib/anomaly/rules";
import { normalizePhone } from "@/lib/contact";
import { maskPhone } from "@/server/crm/contact";
import type { DB, Json } from "@/server/db/types";
import { VOID_CORRECTION_WINDOW_MS } from "@/server/counter/voids";
import { realOrder } from "@/server/order/test-orders";
import { captureServerError } from "@/server/telemetry/posthog";

/*
 * Cashier shift anomalies (ADR-053). A closed shift is scored from Counter's own rows: voided dishes
 * (those the kitchen had or whose bill was printed, and those taken off in the 2-minute correction
 * window, #301), manual discounts, and the cash count. Each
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

/**
 * The store filter for a scope. `null` means every store of the merchant; an empty list means none
 * (a store-limited member whose stores were all removed), never all.
 */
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
  /**
   * Taken off in the correction window (#301): before the kitchen had it (no ticket, nothing moved on
   * from the queue) and within 2 minutes of the order, with no bill or receipt printed. No PIN was
   * needed, and it still counts.
   */
  inWindow: boolean;
}

/**
 * Voided dishes, for a batch of shifts. Every void counts (#301): one the kitchen had (its ticket went
 * out, it or its order moved on from the queue, or it was more than 2 minutes old) or whose bill or
 * receipt was printed, and one taken off in the correction window before that (`inWindow`). The order
 * belongs to the shift; a guest order (no shift) counts for the shift whose cashier voided it while
 * the shift was open.
 */
async function voidedItems(db: Kysely<DB>, shiftIds: readonly string[]): Promise<VoidedItem[]> {
  if (shiftIds.length === 0) return [];
  const { rows } = await sql<{
    shift_id: string; order_id: string; order_no: string; name: string; qty: number; value: string;
    reason: string | null; voided_at: Date; voided_by: string | null; guest_order: boolean; in_window: boolean;
  }>`
    WITH RECURSIVE roots AS (
      SELECT s.id AS shift_id, oi.id, o.id AS order_id, o.order_no, oi.name_snapshot AS name, oi.qty,
             oi.void_reason AS reason, oi.voided_at, u.full_name AS voided_by, (o.shift_id IS NULL) AS guest_order,
             -- The PIN gate's own answer, stored on the void (review of #305): one clock, decided once.
             -- A void older than the event table (migration 0047) has no row and is measured from its times.
             NOT (coalesce(v.after_kitchen,
                           coalesce(oi.kitchen_printed_at <= oi.voided_at, false)
                           OR coalesce(least(oi.preparing_at, oi.ready_at, oi.served_at) <= oi.voided_at, false)
                           OR CASE WHEN o.kitchen_release_at IS NULL THEN oi.voided_at > o.placed_at + ${VOID_CORRECTION_WINDOW_MS} * interval '1 millisecond'
                                   -- A held pre-order is in the kitchen only once the server released it.
                                   ELSE coalesce(oi.voided_at > o.kitchen_released_at + ${VOID_CORRECTION_WINDOW_MS} * interval '1 millisecond', false) END
                           OR EXISTS (SELECT 1 FROM order_status_history h
                                      WHERE h.order_id = o.id AND h.to_status IN ('preparing','ready','completed') AND h.created_at <= oi.voided_at))
                  OR EXISTS (SELECT 1 FROM print_jobs pj
                             WHERE pj.order_id = o.id AND pj.type IN ('receipt','bill') AND pj.status = 'printed'
                               AND pj.printed_at <= oi.voided_at)) AS in_window
      FROM cashier_shifts s
      JOIN orders o ON o.store_id = s.store_id
       AND (o.shift_id = s.id OR (o.shift_id IS NULL AND o.business_date BETWEEN s.business_date AND s.business_date + 1))
      JOIN order_items oi ON oi.order_id = o.id AND oi.depth = 0 AND oi.voided_at IS NOT NULL
      LEFT JOIN order_item_voids v ON v.order_item_id = oi.id
      LEFT JOIN memberships m ON m.id = oi.voided_by
      LEFT JOIN users u ON u.id = m.user_id
      WHERE s.id = ANY(${[...shiftIds]}::uuid[]) AND NOT o.is_test
        AND (o.shift_id = s.id OR (oi.voided_by = s.opened_by AND oi.voided_at BETWEEN s.opened_at AND s.closed_at))
    ), tree AS (
      SELECT id AS root_id, id FROM roots
      UNION ALL
      SELECT t.root_id, c.id FROM order_items c JOIN tree t ON c.parent_order_item_id = t.id
    )
    SELECT r.shift_id, r.order_id, r.order_no, r.name, r.qty, r.reason, r.voided_at, r.voided_by, r.guest_order, r.in_window,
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
    inWindow: r.in_window,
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
  /** A manager approved it with a PIN (#158); it counts at a lower weight. */
  approvedByManager: boolean;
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
    // A manager entered their PIN for it on Counter (#158, ADR-057); a cashier who holds
    // `order.discount` themselves applies it with no approval, and it counts in full.
    .select(sql<boolean>`d.approval_id IS NOT NULL`.as("approved_by_manager"))
    .where("o.shift_id", "in", [...shiftIds])
    .where(realOrder("o"))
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
    approvedByManager: r.approved_by_manager,
  }));
}

export interface DoubleUsedVoucher {
  shiftId: string;
  orderId: string;
  orderNo: string;
  name: string;
  code: string | null;
  amount: number;
  /** When the late payment settled and the discount was found given twice. */
  at: Date;
  /** A guest's order (QR) without a shift of its own. */
  guestOrder: boolean;
}

/**
 * The shift a voucher discount given twice counts for (#145, ADR-062), as SQL over the order's alias
 * `o` and the moment `at`: the order's own shift; for a guest order (no shift), the store's shift
 * that was open then (the earliest opened, if several were), else the next one to open, else the last
 * one before it. NULL only for a store that never opened a shift (a known gap, ADR-062). Nobody at the
 * till caused it, so the reason says what happened, not who did it.
 */
const doubleUseShift = (at: RawBuilder<unknown>) => sql<string | null>`coalesce(
  o.shift_id,
  (SELECT s.id FROM cashier_shifts s WHERE s.store_id = o.store_id AND s.opened_at <= ${at} AND (s.closed_at IS NULL OR s.closed_at >= ${at})
    ORDER BY s.opened_at, s.id LIMIT 1),
  (SELECT s.id FROM cashier_shifts s WHERE s.store_id = o.store_id AND s.opened_at > ${at} ORDER BY s.opened_at, s.id LIMIT 1),
  (SELECT s.id FROM cashier_shifts s WHERE s.store_id = o.store_id AND s.opened_at <= ${at} ORDER BY s.opened_at DESC, s.id DESC LIMIT 1))`;

/** The shift a double use on this order at `at` counts for, or null when the store has none. */
export async function shiftForDoubleUse(db: Kysely<DB>, merchantId: string, orderId: string, at: Date): Promise<string | null> {
  const { rows } = await sql<{ shift_id: string | null }>`
    SELECT ${doubleUseShift(sql`${at}::timestamptz`)} AS shift_id
    FROM orders o WHERE o.id = ${orderId} AND o.merchant_id = ${merchantId}`.execute(db);
  return rows[0]?.shift_id ?? null;
}

/** Member voucher discounts given twice, for a batch of shifts, each on the shift `doubleUseShift` picks. */
async function doubleUsedVouchers(db: Kysely<DB>, shiftIds: readonly string[]): Promise<DoubleUsedVoucher[]> {
  if (shiftIds.length === 0) return [];
  const { rows } = await sql<{
    shift_id: string; order_id: string; order_no: string; name: string; code: string | null; amount: string; at: Date; guest_order: boolean;
  }>`
    SELECT x.shift_id, o.id AS order_id, o.order_no, d.name, d.code, d.amount::text AS amount, d.double_used_at AS at,
           (o.shift_id IS NULL) AS guest_order
    FROM order_discounts d
    JOIN orders o ON o.id = d.order_id
    CROSS JOIN LATERAL (SELECT ${doubleUseShift(sql`d.double_used_at`)} AS shift_id) x
    WHERE d.double_used_at IS NOT NULL
      AND x.shift_id = ANY(${[...shiftIds]}::uuid[])
    ORDER BY d.double_used_at, d.id`.execute(db);
  return rows.map((r) => ({
    shiftId: r.shift_id,
    orderId: r.order_id,
    orderNo: r.order_no,
    name: r.name,
    code: r.code,
    amount: Number(r.amount),
    at: r.at,
    guestOrder: r.guest_order,
  }));
}

export interface MemberRedeem {
  shiftId: string;
  orderId: string;
  orderNo: string;
  name: string;
  amount: number;
  /** A use at the till, or a removal of one (#607, PM): a use, removal and use again shows all three. */
  action: "applied" | "removed";
  at: Date;
  /** The guest's number, masked: the owner sees which uses share a number, not the number. */
  phone: string;
  /** Which number of the shift it is (1, 2, …): two numbers can share a mask. */
  guest: number;
  appliedBy: string | null;
}

/**
 * Member vouchers used at the till (#403, ADR-077) and removed again, from the event log, for members
 * with `MEMBER_REDEEM_REPEAT_AT` or more uses in the shift. Every use counts, also one removed later
 * or on an order cancelled later, so use, remove, use is two (PM condition on #607). A guest's own
 * voucher from Servana Order is not in the log: it cannot be removed at the till.
 */
async function memberRedeems(db: Kysely<DB>, shiftIds: readonly string[]): Promise<MemberRedeem[]> {
  if (shiftIds.length === 0) return [];
  const rows = await db
    .selectFrom("counter_member_voucher_events as e")
    .innerJoin("orders as o", "o.id", "e.order_id")
    .leftJoin("memberships as m", "m.id", "e.membership_id")
    .leftJoin("users as u", "u.id", "m.user_id")
    .select(["e.shift_id", "e.customer_id", "e.phone_masked", "e.action", "e.voucher_name", "e.amount", "e.created_at", "o.id as order_id", "o.order_no", "u.full_name"])
    .where("e.shift_id", "in", [...shiftIds])
    .whereRef("o.merchant_id", "=", "e.merchant_id")
    .where(realOrder("o"))
    .orderBy("e.created_at")
    .orderBy("e.seq")
    .execute();
  const key = (r: (typeof rows)[number]) => `${r.shift_id}:${r.customer_id}`;
  const uses = new Map<string, number>();
  for (const r of rows) if (r.action === "applied") uses.set(key(r), (uses.get(key(r)) ?? 0) + 1);
  // Numbered in order of first use per shift.
  const guests = new Map<string, number>();
  const guestOf = (r: (typeof rows)[number]) => {
    if (!guests.has(key(r))) guests.set(key(r), [...guests.keys()].filter((k) => k.startsWith(`${r.shift_id}:`)).length + 1);
    return guests.get(key(r))!;
  };
  return rows
    .filter((r) => (uses.get(key(r)) ?? 0) >= MEMBER_REDEEM_REPEAT_AT)
    .map((r) => ({
      shiftId: r.shift_id!,
      orderId: r.order_id,
      orderNo: r.order_no,
      name: r.voucher_name,
      amount: Number(r.amount),
      action: r.action === "removed" ? "removed" : "applied",
      at: r.created_at,
      phone: r.phone_masked,
      guest: guestOf(r),
      appliedBy: r.full_name,
    }));
}

export interface NumberEarning {
  shiftId: string;
  orderId: string;
  orderNo: string;
  /** The order's grand total, integer rupiah. */
  amount: number;
  /** The number, masked: a staff member's too. */
  phone: string;
  /** Which number of the shift it is (1, 2, …): two numbers can share a mask. */
  guest: number;
  /** The number is a staff member's or the store's own. */
  staff: boolean;
  /** This shift gave the number; false: another shift did, and this one completed the order. */
  given: boolean;
  /** Typed in the cart, kept by "Cari" in Pelanggan, or "Nomor lain" for the struk. */
  source: "order_create" | "lookup" | "receipt";
  attachedBy: string | null;
}

/**
 * The store's own numbers and its staff's (#608, PM on #610): the store's phone, and each staff
 * member's WhatsApp number on the daily summary (`owner_summary_recipients`, the number Servana knows
 * for a staff member, as "Kirim tes" reads it, #539) when they may work at the store. ASSUMPTION:
 * staff have no phone field of their own, so a cashier who is not a summary recipient is not known.
 */
async function staffNumbers(db: Kysely<DB>, merchantId: string, storeId: string): Promise<Set<string>> {
  const [store, recipients, staffPhones] = await Promise.all([
    db.selectFrom("stores").select("phone").where("id", "=", storeId).where("merchant_id", "=", merchantId).executeTakeFirst(),
    db
      .selectFrom("owner_summary_recipients as r")
      .innerJoin("memberships as m", (join) => join.onRef("m.id", "=", "r.membership_id").onRef("m.merchant_id", "=", "r.merchant_id"))
      .select("r.phone")
      .where("r.merchant_id", "=", merchantId)
      .where("r.removed_at", "is", null)
      .where("m.is_platform_support", "=", false)
      .where((eb) =>
        eb.or([
          eb.not(eb.exists(eb.selectFrom("membership_stores as ms").select("ms.store_id").whereRef("ms.membership_id", "=", "m.id"))),
          eb.exists(eb.selectFrom("membership_stores as ms").select("ms.store_id").whereRef("ms.membership_id", "=", "m.id").where("ms.store_id", "=", storeId)),
        ]),
      )
      .execute(),
    db
      .selectFrom("memberships")
      .select((eb) => [eb.ref("phone").as("phone")])
      .where("merchant_id", "=", merchantId)
      .where("is_platform_support", "=", false)
      .where("status", "=", "active")
      .where("phone", "is not", null)
      .where((eb) =>
        eb.or([
          eb.not(eb.exists(eb.selectFrom("membership_stores as ms").select("ms.store_id").whereRef("ms.membership_id", "=", "memberships.id"))),
          eb.exists(eb.selectFrom("membership_stores as ms").select("ms.store_id").whereRef("ms.membership_id", "=", "memberships.id").where("ms.store_id", "=", storeId)),
        ]),
      )
      .execute() as Promise<{ phone: string }[]>,
  ]);
  return new Set([
    store?.phone,
    ...recipients.map((r) => r.phone),
    ...staffPhones.map((s) => s.phone),
  ].map((p) => normalizePhone(p)).filter((p): p is string => p !== null));
}


/**
 * Completed orders that earn (the CRM programme is on) whose number the cashier gave them in the
 * shift (#608, PM on #610), from `counter_customer_number_events`: the last number given to an order
 * counts, in the shift it was given in. A web guest's own number is not in the log, so a guest order
 * counts only when the cashier changed its number. Kept per shift only for numbers with
 * `NUMBER_EARN_REPEAT_AT` or more orders, or a staff number; the number leaves here masked.
 */
async function numberEarnings(db: Kysely<DB>, shifts: readonly Pick<ShiftRow, "id" | "store_id" | "merchant_id">[]): Promise<NumberEarning[]> {
  if (shifts.length === 0) return [];
  const ids = shifts.map((s) => s.id);
  const rows = (
    await sql<{ shift_id: string; order_id: string; order_no: string; grand_total: string; customer_phone: string; source: "order_create" | "lookup" | "receipt"; full_name: string | null; given: boolean }>`
      WITH latest AS (
        SELECT DISTINCT ON (e.order_id) e.order_id, e.shift_id, e.merchant_id, e.store_id, e.source, e.membership_id, e.created_at, e.seq
        FROM counter_customer_number_events e
        WHERE e.order_id IN (
          SELECT x.order_id FROM counter_customer_number_events x WHERE x.shift_id = ANY(${ids}::uuid[])
          UNION
          SELECT y.order_id FROM payments y WHERE y.shift_id = ANY(${ids}::uuid[]) AND y.order_id IS NOT NULL
        )
        ORDER BY e.order_id, e.created_at DESC, e.seq DESC
      ),
      earned AS (
        SELECT l.*, o.id AS oid, o.order_no, o.grand_total, o.customer_phone,
               -- The shift that took the payment completing the order: where it earned (Hermes delta 1).
               (SELECT pay.shift_id FROM payments pay
                 WHERE pay.order_id = o.id AND pay.status = 'paid' AND pay.shift_id IS NOT NULL
                 ORDER BY pay.paid_at DESC NULLS LAST, pay.id DESC LIMIT 1) AS paid_shift
        FROM latest l
        JOIN orders o ON o.id = l.order_id AND o.merchant_id = l.merchant_id AND o.store_id = l.store_id
        JOIN crm_programs p ON p.merchant_id = o.merchant_id AND p.is_active
        -- A number the guest proved at the till is the guest's own, not one the cashier gave (QA M1 on #610).
        WHERE l.source <> 'proof'
          AND o.status = 'completed'
          AND o.customer_phone IS NOT NULL
          AND ${realOrder("o")}
      )
      -- Both shifts own it (ADR-077): the one that gave the number and the one that completed the order,
      -- so giving numbers in one shift and completing in the next stays visible in each.
      SELECT x.shift_id, l.oid AS order_id, l.order_no, l.grand_total::text AS grand_total, l.customer_phone, l.source, u.full_name,
             (x.shift_id = l.shift_id) AS given
      FROM earned l
      CROSS JOIN LATERAL (SELECT DISTINCT s AS shift_id FROM unnest(ARRAY[l.shift_id, l.paid_shift]) AS s WHERE s IS NOT NULL) x
      LEFT JOIN memberships m ON m.id = l.membership_id AND m.merchant_id = l.merchant_id
      LEFT JOIN users u ON u.id = m.user_id
      WHERE x.shift_id = ANY(${ids}::uuid[])
      ORDER BY l.created_at, l.seq`.execute(db)
  ).rows;
  const staffOf = new Map<string, Set<string>>();
  for (const shift of shifts) {
    if (!staffOf.has(shift.store_id)) staffOf.set(shift.store_id, await staffNumbers(db, shift.merchant_id, shift.store_id));
  }
  const storeOf = new Map(shifts.map((s) => [s.id, s.store_id]));
  const key = (r: (typeof rows)[number]) => `${r.shift_id}:${r.customer_phone}`;
  const orders = new Map<string, number>();
  for (const r of rows) orders.set(key(r), (orders.get(key(r)) ?? 0) + 1);
  const guests = new Map<string, number>();
  const guestOf = (r: (typeof rows)[number]) => {
    if (!guests.has(key(r))) guests.set(key(r), [...guests.keys()].filter((k) => k.startsWith(`${r.shift_id}:`)).length + 1);
    return guests.get(key(r))!;
  };
  return rows.flatMap((r) => {
    const staff = staffOf.get(storeOf.get(r.shift_id)!)!.has(r.customer_phone);
    if (!staff && (orders.get(key(r)) ?? 0) < NUMBER_EARN_REPEAT_AT) return [];
    return [{
      shiftId: r.shift_id,
      orderId: r.order_id,
      orderNo: r.order_no,
      amount: Number(r.grand_total),
      phone: maskPhone(r.customer_phone),
      guest: guestOf(r),
      staff,
      source: r.source,
      given: r.given,
      attachedBy: r.full_name,
    }];
  });
}

export interface NumberReplacement {
  shiftId: string;
  orderId: string;
  orderNo: string;
  /** Both masked, as the event keeps them. */
  from: string;
  to: string;
  /** "Cari", "Nomor lain" for the struk, or the guest's proof of the new number. */
  source: "lookup" | "receipt" | "proof";
  by: string | null;
  at: Date;
}

/**
 * Numbers replaced on an order at the till in the shift (QA M1 on #610): every one is listed on the
 * shift page; the cashier's (not a guest's proof) flag the shift, `number_replaced`.
 */
async function numberReplacements(db: Kysely<DB>, shiftIds: readonly string[]): Promise<NumberReplacement[]> {
  if (shiftIds.length === 0) return [];
  const rows = await db
    .selectFrom("counter_customer_number_events as e")
    .innerJoin("orders as o", (join) => join.onRef("o.id", "=", "e.order_id").onRef("o.merchant_id", "=", "e.merchant_id"))
    .leftJoin("memberships as m", (join) => join.onRef("m.id", "=", "e.membership_id").onRef("m.merchant_id", "=", "e.merchant_id"))
    .leftJoin("users as u", "u.id", "m.user_id")
    .select(["e.shift_id", "e.order_id", "o.order_no", "e.previous_phone_masked", "e.phone_masked", "e.source", "u.full_name", "e.created_at"])
    .where("e.shift_id", "in", [...shiftIds])
    .where("e.previous_phone_masked", "is not", null)
    .where(realOrder("o"))
    .orderBy("e.created_at")
    .orderBy("e.seq")
    .execute();
  return rows.map((r) => ({
    shiftId: r.shift_id!,
    orderId: r.order_id,
    orderNo: r.order_no,
    from: r.previous_phone_masked!,
    to: r.phone_masked ?? "****",
    source: r.source as NumberReplacement["source"],
    by: r.full_name,
    at: r.created_at,
  }));
}

/** Orders per number, as the score reads them. */
function earningsOf(rows: readonly NumberEarning[]): NonNullable<ShiftMetrics["numberEarnings"]> {
  const byGuest = new Map<number, { phone: string; count: number; amount: number; staff: boolean }>();
  for (const r of rows) {
    const entry = byGuest.get(r.guest) ?? { phone: r.phone, count: 0, amount: 0, staff: r.staff };
    entry.count += 1;
    entry.amount += r.amount;
    byGuest.set(r.guest, entry);
  }
  return [...byGuest.values()];
}

/** Uses per member, as the score reads them: removals are shown, never subtracted from the count. */
function repeatsOf(rows: readonly MemberRedeem[]): NonNullable<ShiftMetrics["memberRedeemRepeats"]> {
  const byGuest = new Map<number, { phone: string; count: number; removed: number; amount: number }>();
  for (const r of rows) {
    const entry = byGuest.get(r.guest) ?? { phone: r.phone, count: 0, removed: 0, amount: 0 };
    if (r.action === "applied") {
      entry.count += 1;
      entry.amount += r.amount;
    } else {
      entry.removed += 1;
      entry.amount -= r.amount;
    }
    byGuest.set(r.guest, entry);
  }
  return [...byGuest.values()];
}

async function shiftMetrics(db: Kysely<DB>, shifts: readonly ShiftRow[]): Promise<Map<string, ShiftMetrics>> {
  const ids = shifts.map((s) => s.id);
  const [sales, voids, discounts, doubleUsed, redeems, earnings, replacements] = await Promise.all([
    sql<{ shift_id: string; rung_up: string; subtotal: string }>`
      SELECT o.shift_id,
             coalesce((SELECT sum(oi.line_total) FROM order_items oi JOIN orders x ON x.id = oi.order_id WHERE x.shift_id = o.shift_id), 0)::text AS rung_up,
             coalesce(sum(o.subtotal) FILTER (WHERE o.status <> 'cancelled'), 0)::text AS subtotal
      FROM orders o WHERE o.shift_id = ANY(${ids}::uuid[]) AND NOT o.is_test GROUP BY o.shift_id`.execute(db),
    voidedItems(db, ids),
    manualDiscounts(db, ids),
    doubleUsedVouchers(db, ids),
    memberRedeems(db, ids),
    numberEarnings(db, shifts),
    numberReplacements(db, ids),
  ]);
  const bySales = new Map(sales.rows.map((r) => [r.shift_id, r]));
  const out = new Map<string, ShiftMetrics>();
  for (const shift of shifts) {
    const v = voids.filter((row) => row.shiftId === shift.id);
    const d = discounts.filter((row) => row.shiftId === shift.id);
    const late = v.filter((row) => !row.inWindow);
    const early = v.filter((row) => row.inWindow);
    // A guest order's voided dish is not in the shift's own orders; add it so the rate stays a share.
    const guestVoids = v.filter((row) => row.guestOrder).reduce((sum, row) => sum + row.value, 0);
    out.set(shift.id, {
      rungUp: Number(bySales.get(shift.id)?.rung_up ?? 0) + guestVoids,
      subtotal: Number(bySales.get(shift.id)?.subtotal ?? 0),
      // Portions, not lines: one line of 8× Nasi Goreng is eight dishes (#191).
      voidAfterPrintCount: late.reduce((sum, row) => sum + row.qty, 0),
      voidAfterPrintValue: late.reduce((sum, row) => sum + row.value, 0),
      voidInWindowCount: early.reduce((sum, row) => sum + row.qty, 0),
      voidInWindowValue: early.reduce((sum, row) => sum + row.value, 0),
      manualDiscountCount: d.length,
      manualDiscountValue: d.reduce((sum, row) => sum + row.amount, 0),
      manualDiscountApprovedValue: d.filter((row) => row.approvedByManager).reduce((sum, row) => sum + row.amount, 0),
      cashDifference: shift.cash_difference === null ? null : Number(shift.cash_difference),
      voucherDoubleUseCount: doubleUsed.filter((row) => row.shiftId === shift.id).length,
      voucherDoubleUseValue: doubleUsed.filter((row) => row.shiftId === shift.id).reduce((sum, row) => sum + row.amount, 0),
      memberRedeemRepeats: repeatsOf(redeems.filter((row) => row.shiftId === shift.id)),
      numberEarnings: earningsOf(earnings.filter((row) => row.shiftId === shift.id)),
      numberReplacements: replacements
        .filter((row) => row.shiftId === shift.id && row.source !== "proof")
        .map((row) => ({ orderNo: row.orderNo, from: row.from, to: row.to })),
    });
  }
  return out;
}

const signalsOf = (reasons: Json): Signal[] =>
  Array.isArray(reasons)
    ? reasons.flatMap((r) => (r && typeof r === "object" && !Array.isArray(r) && SIGNALS.includes(r.signal as Signal) ? [r.signal as Signal] : []))
    : [];

/** "2026-10-16" minus n days, as "YYYY-MM-DD". */
const minusDays = (date: string, days: number) => {
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() - days);
  return d.toISOString().slice(0, 10);
};

interface HistoryRow {
  shiftId: string;
  cashierId: string;
  businessDate: string;
  closedAt: Date;
  metrics: ShiftMetrics;
  reasons: Json;
  label: AnomalyLabel | null;
}

/**
 * The scored shifts of one store that a batch's history can need: 90 days (the label lookback, which
 * covers the 28-day baseline) before the batch's first business date, up to its last. One query per
 * store and batch; each shift's history is then picked from it in memory.
 */
async function storeHistory(db: Kysely<DB>, merchantId: string, storeId: string, shifts: readonly ShiftRow[]): Promise<Map<string, HistoryRow>> {
  const dates = shifts.map((s) => s.business_date).sort();
  const lastClose = shifts.reduce((max, s) => (s.closed_at > max ? s.closed_at : max), shifts[0].closed_at);
  const rows = await db
    .selectFrom("shift_anomalies")
    .select(["shift_id", "cashier_id", sql<string>`business_date::text`.as("business_date"), "closed_at", "metrics", "reasons", "label"])
    .where("merchant_id", "=", merchantId)
    .where("store_id", "=", storeId)
    .where(sql<boolean>`business_date >= ${minusDays(dates[0], LABEL_LOOKBACK_DAYS)}::date`)
    .where((eb) => eb.or([eb("business_date", "<=", sql<Date>`${dates[dates.length - 1]}::date`), eb("closed_at", "<", lastClose)]))
    .execute();
  return new Map(
    rows.map((r) => [
      r.shift_id,
      {
        shiftId: r.shift_id,
        cashierId: r.cashier_id,
        businessDate: r.business_date,
        closedAt: r.closed_at,
        metrics: r.metrics as unknown as ShiftMetrics,
        reasons: r.reasons,
        label: r.label as AnomalyLabel | null,
      },
    ]),
  );
}

/** One shift's history from its store's rows: earlier shifts of 28 business days, and recent labels. */
function history(rows: Map<string, HistoryRow>, shift: ShiftRow) {
  const baselineFrom = minusDays(shift.business_date, BASELINE_DAYS);
  const labelFrom = minusDays(shift.business_date, LABEL_LOOKBACK_DAYS);
  const earlier: HistoryRow[] = [];
  const labelled: HistoryRow[] = [];
  for (const row of rows.values()) {
    if (row.shiftId === shift.id) continue;
    // A shift the owner wants checked is not what normal looks like.
    if (row.closedAt < shift.closed_at && row.businessDate >= baselineFrom && row.label !== "perlu_dicek") earlier.push(row);
    if (row.label && row.businessDate >= labelFrom && row.businessDate <= shift.business_date) labelled.push(row);
  }
  const baselines = {} as Baselines;
  for (const signal of SIGNALS) {
    const values = (list: HistoryRow[]) => list.map((row) => signalValue(signal, row.metrics)).filter((v): v is number => v !== null);
    // Correction-window voids are judged against the other cashiers of the store only (#301).
    baselines[signal] =
      signal === "void_in_window"
        ? { store: values(earlier.filter((row) => row.cashierId !== shift.opened_by)), cashier: [] }
        : { store: values(earlier), cashier: values(earlier.filter((row) => row.cashierId === shift.opened_by)) };
  }
  const relaxed = relaxedSignals(labelled.map((row) => ({ label: row.label!, signals: signalsOf(row.reasons) })));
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
      // A shift closed before business dates were stored takes the local date it closed on.
      sql<string>`coalesce(s.business_date, (s.closed_at AT TIME ZONE st.timezone)::date)::text`.as("business_date"),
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
  if (shifts.length === 0) return 0;
  const storeIds = [...new Set(shifts.map((s) => s.store_id))];
  const [metrics, thresholds, ...stores] = await Promise.all([
    shiftMetrics(db, shifts),
    merchantThresholds(db, merchantId),
    ...storeIds.map((storeId) => storeHistory(db, merchantId, storeId, shifts.filter((s) => s.store_id === storeId))),
  ]);
  const historyOf = new Map(storeIds.map((storeId, i) => [storeId, stores[i]]));
  for (const shift of shifts) {
    const m = metrics.get(shift.id)!;
    const rows = historyOf.get(shift.store_id)!;
    const { baselines, relaxed } = history(rows, shift);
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
    // The next shift in the batch reads this one as history, as a fresh query would.
    rows.set(shift.id, {
      shiftId: shift.id,
      cashierId: shift.opened_by,
      businessDate: shift.business_date,
      closedAt: shift.closed_at,
      metrics: m,
      reasons: result.reasons as unknown as Json,
      label: rows.get(shift.id)?.label ?? null,
    });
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
 * Scores closed shifts between two business dates: those without a row or scored by older rules, or
 * every one with `recompute`. The 28 days before `from` are scored too when missing or stale, since
 * they are the history. Oldest first. Returns how many it scored.
 */
export async function refreshShiftAnomalies(
  db: Kysely<DB>,
  input: AnomalyScope & { from: string; to: string; recompute?: boolean; limit?: number; now?: Date },
): Promise<number> {
  const date = sql<string>`coalesce(s.business_date, (s.closed_at AT TIME ZONE st.timezone)::date)`;
  const missingOrStale = sql<boolean>`(a.shift_id IS NULL OR a.rules_version < ${RULES_VERSION})`;
  const rows = await db
    .selectFrom("cashier_shifts as s")
    .innerJoin("stores as st", "st.id", "s.store_id")
    .leftJoin("shift_anomalies as a", "a.shift_id", "s.id")
    .select("s.id")
    .where("st.merchant_id", "=", input.merchantId)
    .where(sql<boolean>`${storeLimit("s.store_id", input.storeIds)}`)
    .where("s.status", "=", "closed")
    .where("s.closed_at", "is not", null)
    .where(
      input.recompute
        ? sql<boolean>`(${date} BETWEEN ${input.from}::date AND ${input.to}::date
            OR (${date} BETWEEN ${input.from}::date - ${BASELINE_DAYS}::int AND ${input.to}::date AND ${missingOrStale}))`
        : sql<boolean>`(${date} BETWEEN ${input.from}::date - ${BASELINE_DAYS}::int AND ${input.to}::date AND ${missingOrStale})`,
    )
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
  cashierId: string;
  /**
   * Only with `withCashierName`: Studio shows the name to the owner and that store's manager. Null
   * otherwise, so the daily WhatsApp summary (#153) never has it.
   */
  cashierName: string | null;
  score: number;
  label: AnomalyLabel | null;
  /** One neutral line without the cashier's name, for the daily WhatsApp summary (#153). */
  summary: string;
  reasons: { signal: Reason["signal"]; text: string }[];
}

/**
 * Flagged shifts between two business dates, highest score first. Shifts in the range not scored yet
 * are scored first. No permission check: Studio checks `report.read` before calling, and the daily
 * summary (#153) decides who receives it. Cashier names are left out unless asked for, per store.
 */
export async function listFlaggedShifts(
  db: Kysely<DB>,
  input: AnomalyScope & {
    from: string;
    to: string;
    /** true: only shifts with a label; false: only those without; left out: both. */
    labeled?: boolean;
    /** Names for every store (true), for these stores only, or none (false, the default). */
    withCashierName?: boolean | readonly string[];
  },
): Promise<FlaggedShift[]> {
  await refreshShiftAnomalies(db, { merchantId: input.merchantId, storeIds: input.storeIds, from: input.from, to: input.to });
  const rows = await db
    .selectFrom("shift_anomalies as a")
    .innerJoin("stores as st", (join) => join.onRef("st.id", "=", "a.store_id").onRef("st.merchant_id", "=", "a.merchant_id"))
    .innerJoin("cashier_shifts as s", "s.id", "a.shift_id")
    .select([
      "a.shift_id", "a.store_id", "st.name as store_name", sql<string>`a.business_date::text`.as("business_date"), "a.cashier_id",
      "a.score", "a.label", "a.reasons", sql<string>`to_char(s.opened_at AT TIME ZONE st.timezone, 'HH24.MI')`.as("opened_local"),
    ])
    .where("a.merchant_id", "=", input.merchantId)
    .where(sql<boolean>`${storeLimit("a.store_id", input.storeIds)}`)
    .where(sql<boolean>`a.business_date BETWEEN ${input.from}::date AND ${input.to}::date`)
    .where("a.flagged", "=", true)
    .$if(input.labeled !== undefined, (q) => q.where("a.label", input.labeled ? "is not" : "is", null))
    .orderBy("a.score", "desc")
    .orderBy("a.business_date", "desc")
    .orderBy("a.shift_id")
    .execute();
  const nameStores = input.withCashierName ?? false;
  const named = (storeId: string) => nameStores === true || (Array.isArray(nameStores) && nameStores.includes(storeId));
  const cashierIds = [...new Set(rows.filter((row) => named(row.store_id)).map((row) => row.cashier_id))];
  const names =
    cashierIds.length
      ? new Map(
          (
            await db
              .selectFrom("memberships as m")
              .innerJoin("users as u", "u.id", "m.user_id")
              .select(["m.id", "u.full_name"])
              .where("m.merchant_id", "=", input.merchantId)
              .where("m.id", "in", cashierIds)
              .execute()
          ).map((m) => [m.id, m.full_name]),
        )
      : null;
  return rows.map((row) => {
    const reasons = row.reasons as unknown as Reason[];
    return {
      shiftId: row.shift_id,
      storeId: row.store_id,
      storeName: row.store_name,
      businessDate: row.business_date,
      cashierId: row.cashier_id,
      cashierName: names && named(row.store_id) ? (names.get(row.cashier_id) ?? "Kasir") : null,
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
    .leftJoin("memberships as cm", "cm.id", "s.closed_by")
    .leftJoin("users as cu", "cu.id", "cm.user_id")
    .select([
      "a.shift_id", "a.store_id", "a.cashier_id", "st.name as store_name", "st.timezone", "u.full_name as cashier_name",
      sql<string>`a.business_date::text`.as("business_date"), "a.score", "a.flagged", "a.label", "a.labeled_at",
      "lu.full_name as labeled_by_name", "a.labeled_by", "a.reasons", "a.metrics", "s.opened_at", "s.closed_at", "s.device_id", "s.opening_cash", "s.note", "cu.full_name as closed_by_name",
      "s.expected_cash", "s.counted_cash", "s.cash_difference",
    ])
    .where("a.shift_id", "=", shiftId)
    .where("a.merchant_id", "=", scope.merchantId)
    .where(sql<boolean>`${storeLimit("a.store_id", scope.storeIds)}`)
    .executeTakeFirst();
  if (!row) return null;
  const [voids, discounts, doubleUsed, redeems, earnings, replacements, movements] = await Promise.all([
    voidedItems(db, [shiftId]),
    manualDiscounts(db, [shiftId]),
    doubleUsedVouchers(db, [shiftId]),
    memberRedeems(db, [shiftId]),
    numberEarnings(db, [{ id: shiftId, store_id: row.store_id, merchant_id: scope.merchantId }]),
    numberReplacements(db, [shiftId]),
    db.selectFrom("cash_movements").select(["type", "amount", "reason", "created_at"]).where("shift_id", "=", shiftId).orderBy("created_at").execute() as Promise<{ phone: string }[]>,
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
    /** The owner labelled their own shift (a one-outlet warung where the owner is the cashier). */
    selfLabeled: row.labeled_by !== null && row.labeled_by === row.cashier_id,
    /**
     * The note the cashier typed when closing. Counter sends a note only at the close (ShiftScreen);
     * `cashier_shifts.note` is one column, so a note sent through the API at the opening would show here
     * too until the close replaces it (assumption: Counter's own UI never does that).
     */
    closingNote: row.note && row.closed_at ? { text: row.note, byName: row.closed_by_name, at: row.closed_at } : null,
    reasons: row.reasons as unknown as Reason[],
    metrics: row.metrics as unknown as ShiftMetrics,
    openedAt: row.opened_at,
    closedAt: row.closed_at,
    /** The till the shift ran on: the approvals log reads the PINs given there while it was open. */
    deviceId: row.device_id,
    cash: { opening: Number(row.opening_cash), expected: n(row.expected_cash), counted: n(row.counted_cash), difference: n(row.cash_difference) },
    voids,
    discounts,
    doubleUsedVouchers: doubleUsed,
    /** Member vouchers used at the till for a number that got several in this shift (#403). */
    memberRedeems: redeems,
    /** Orders a number the cashier gave earned on, for a number with several or a staff number (#608). */
    numberEarnings: earnings,
    /** Numbers replaced on an order at the till in this shift, by the cashier or a guest's proof (QA M1 on #610). */
    numberReplacements: replacements,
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

/**
 * The merchant's Owner: the system role "Owner" (src/server/onboarding/service.ts). labelShift and the
 * shift detail page both ask this, so the button and the outcome cannot disagree.
 */
export async function isOwner(db: Kysely<DB>, merchantId: string, membershipId: string): Promise<boolean> {
  const row = await db
    .selectFrom("memberships as m")
    .innerJoin("roles as r", (join) => join.onRef("r.id", "=", "m.role_id").onRef("r.merchant_id", "=", "m.merchant_id"))
    .select("m.id")
    .where("m.id", "=", membershipId)
    .where("m.merchant_id", "=", merchantId)
    .where("m.status", "=", "active")
    .where("r.is_system", "=", true)
    .where("r.name", "=", "Owner")
    .executeTakeFirst();
  return row !== undefined;
}

/**
 * A stable "Kasir N" per cashier for viewers who may not see names: the cashier's place among the people
 * who have opened a shift at the merchant, by their first shift. The owner and managers who never ran a
 * till take no number, and a new cashier only ever adds the next one, so the list and the detail page
 * show the same number.
 */
export async function cashierNumbers(db: Kysely<DB>, merchantId: string, cashierIds: readonly string[]): Promise<Map<string, number>> {
  if (cashierIds.length === 0) return new Map();
  const { rows } = await sql<{ id: string; n: number }>`
    SELECT id, n FROM (
      SELECT s.opened_by AS id, row_number() OVER (ORDER BY min(s.opened_at), s.opened_by)::int AS n
      FROM cashier_shifts s JOIN stores st ON st.id = s.store_id
      WHERE st.merchant_id = ${merchantId}
      GROUP BY s.opened_by
    ) ranked WHERE id = ANY(${[...cashierIds]}::uuid[])`.execute(db);
  return new Map(rows.map((r) => [r.id, r.n]));
}

/** The "wajar" / "perlu dicek" on a scored shift, or null to clear it. Only the owner may label their own shift. */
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
  // Nobody labels their own shift, except the owner: in a one-outlet warung the owner is the cashier.
  // Checked against the membership's role here, not taken from the caller.
  if (row.cashier_id === actor.membershipId && !(await isOwner(db, actor.merchantId, actor.membershipId))) {
    throw new AnomalyError("Shift Anda sendiri dinilai oleh orang lain.");
  }
  await db
    .updateTable("shift_anomalies")
    .set(label ? { label, labeled_by: actor.membershipId, labeled_at: now } : { label: null, labeled_by: null, labeled_at: null })
    .where("shift_id", "=", shiftId)
    .where("merchant_id", "=", actor.merchantId)
    .execute();
}

// ---------------------------------------------------------------- Warning thresholds

/** How far back a threshold change rescores (ADR-053). */
export const RESCORE_DAYS = 30;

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
  for (const row of rows) if ((THRESHOLD_SIGNALS as readonly string[]).includes(row.signal) && row.value !== null) out[row.signal as Signal] = Number(row.value);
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
      .execute() as Promise<{ phone: string }[]>,
  ]);
  // Only the thresholds the owner sets; `void_in_window` keeps its fixed rule (#301).
  return {
    values: Object.fromEntries(THRESHOLD_SIGNALS.map((signal) => [signal, values[signal]])) as Record<ThresholdSignal, number>,
    changed: Object.fromEntries(THRESHOLD_SIGNALS.map((signal) => [signal, values[signal] !== DEFAULT_THRESHOLDS[signal]])) as Record<ThresholdSignal, boolean>,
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

/** Why an account limited to some stores sees the thresholds but cannot change them. */
export const THRESHOLDS_LIMITED_MESSAGE = "Akun Anda hanya mengelola toko tertentu, jadi tidak bisa mengubah ambang peringatan yang berlaku untuk semua toko.";

/**
 * Changes the merchant's thresholds (null = back to the default), records each change and rescores
 * the last 30 days. Only values that differ from the one in force are written, so saving the same
 * form twice adds nothing and rescores nothing. Returns the signals that changed.
 */
export async function setThresholds(
  db: Kysely<DB>,
  actor: Pick<LabelActor, "merchantId" | "storeIds" | "membershipId" | "canLabel">,
  next: Partial<Record<Signal, number | null>>,
  now = new Date(),
): Promise<Signal[]> {
  if (!actor.canLabel || !actor.membershipId) throw new AnomalyError("Akun Anda tidak punya izin mengubah ambang peringatan.");
  // The thresholds apply to every store and the change rescores every store, so only an account
  // that manages all stores may change them (#498).
  if (actor.storeIds !== null) throw new AnomalyError(THRESHOLDS_LIMITED_MESSAGE);
  const run = async (trx: Kysely<DB>) => {
    // Two owners saving at once: one after the other, so each "from" is the value really in force.
    await sql`SELECT pg_advisory_xact_lock(hashtextextended(${`anomaly-thresholds:${actor.merchantId}`}, 0))`.execute(trx);
    const current = await merchantThresholds(trx, actor.merchantId);
    const changed: Signal[] = [];
    for (const signal of THRESHOLD_SIGNALS) {
      if (!(signal in next)) continue;
      const value = next[signal] ?? null;
      if ((value ?? DEFAULT_THRESHOLDS[signal]) === current[signal]) continue;
      await trx
        .insertInto("shift_anomaly_threshold_changes")
        .values({ merchant_id: actor.merchantId, signal, value, previous: current[signal], changed_by: actor.membershipId!, changed_at: now })
        .execute();
      changed.push(signal);
    }
    // ADR-053: a change applies to the last 30 days too, in the same transaction, so the list never
    // shows flags from the old thresholds next to the new values. One day past today covers stores
    // whose local date is ahead of UTC.
    if (changed.length) {
      const day = 24 * 60 * 60 * 1000;
      const iso = (t: number) => new Date(t).toISOString().slice(0, 10);
      await refreshShiftAnomalies(trx, {
        merchantId: actor.merchantId,
        storeIds: null,
        from: iso(now.getTime() - RESCORE_DAYS * day),
        to: iso(now.getTime() + day),
        recompute: true,
        limit: 10_000,
        now,
      });
    }
    return changed;
  };
  return db.isTransaction ? run(db) : db.transaction().execute(run);
}
