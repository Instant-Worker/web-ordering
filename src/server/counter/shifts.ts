import { sql, type Kysely } from "kysely";
import { scoreClosedShiftSafely } from "@/server/anomaly/shifts";
import type { DB } from "@/server/db/types";
import { realOrder } from "@/server/order/test-orders";
import { requirePermission } from "./auth";
import { businessDate, loadStoreRuntime, requireShift, type CounterContext } from "./context";
import { CounterError, notFound } from "./errors";
import { releaseOpenOrderHolds } from "./member-holds";

/*
 * A cashier shift runs from the opening cash to the counted drawer. The drawer should hold the
 * opening cash, plus cash payments, plus cash put in, minus cash taken out; the difference to what the
 * cashier counts is kept on the shift.
 */

const offlineColumns = (ctx: CounterContext) => ({
  device_created_at: ctx.offline ? ctx.at : null,
  synced_at: ctx.offline ? ctx.now : null,
});

export async function openShift(ctx: CounterContext, input: { id: string; openingCash: number; note?: string }) {
  requirePermission(ctx.actor, "shift.manage");
  const runtime = await loadStoreRuntime(ctx.db, ctx.device.storeId);
  await ctx.db
    .insertInto("cashier_shifts")
    .values({
      id: input.id,
      store_id: ctx.device.storeId,
      device_id: ctx.device.id,
      opened_by: ctx.actor.membershipId,
      opening_cash: input.openingCash,
      business_date: businessDate(runtime, ctx.at),
      opened_at: ctx.at,
      note: input.note ?? null,
      ...offlineColumns(ctx),
    })
    .execute()
    .catch((error: { code?: string; constraint?: string }) => {
      if (error.code === "23505" && error.constraint === "cashier_shifts_one_open") {
        throw new CounterError("invalid_state", "Masih ada shift terbuka di perangkat ini. Tutup dulu.", { reason: "shift_open" });
      }
      if (error.code === "23505") throw new CounterError("conflict", "Id shift sudah dipakai.");
      throw error;
    });
  return shiftSummary(ctx.db, ctx.device.storeId, input.id);
}

export async function closeShift(ctx: CounterContext, input: { shiftId: string; countedCash: number; note?: string }) {
  requirePermission(ctx.actor, "shift.manage");
  const shift = await ctx.db
    .selectFrom("cashier_shifts")
    .select(["id", "status", "device_id"])
    .where("id", "=", input.shiftId)
    .where("store_id", "=", ctx.device.storeId)
    .forUpdate()
    .executeTakeFirst();
  if (!shift) throw notFound("Shift");
  if (shift.status === "closed") throw new CounterError("invalid_state", "Shift ini sudah ditutup.");
  if (shift.device_id !== ctx.device.id) throw new CounterError("forbidden", "Shift ini dibuka di perangkat lain.");

  // Orders left open on this shift give their member vouchers back (Hermes on #607); the count goes in
  // the close summary, so the cashier sees it.
  const releasedVoucherHolds = await releaseOpenOrderHolds(ctx, { shiftId: shift.id });
  const summary = await shiftSummary(ctx.db, ctx.device.storeId, shift.id);
  await ctx.db
    .updateTable("cashier_shifts")
    .set({
      status: "closed",
      closed_by: ctx.actor.membershipId,
      closed_at: ctx.at,
      expected_cash: summary.expectedCash,
      counted_cash: input.countedCash,
      ...(input.note ? { note: input.note } : {}),
    })
    .where("id", "=", shift.id)
    .execute();
  await scoreClosedShiftSafely(ctx.db, ctx.device.merchantId, shift.id, ctx.now);
  return { ...(await shiftSummary(ctx.db, ctx.device.storeId, shift.id)), releasedVoucherHolds };
}

export async function addCashMovement(
  ctx: CounterContext,
  input: { id: string; type: "cash_in" | "cash_out"; amount: number; reason: string; shiftId?: string },
) {
  requirePermission(ctx.actor, "shift.manage");
  const shift = await requireShift(ctx, input.shiftId);
  if (input.type === "cash_out") {
    const summary = await shiftSummary(ctx.db, ctx.device.storeId, shift.id);
    if (input.amount > summary.expectedCash) {
      throw new CounterError("unprocessable", "Uang di laci tidak cukup untuk kas keluar sebesar ini.", { expectedCash: summary.expectedCash });
    }
  }
  await ctx.db
    .insertInto("cash_movements")
    .values({
      id: input.id,
      shift_id: shift.id,
      type: input.type,
      amount: input.amount,
      reason: input.reason,
      created_by: ctx.actor.membershipId,
      created_at: ctx.at,
      device_id: ctx.device.id,
      ...offlineColumns(ctx),
    })
    .execute();
  if (shift.status === "closed") await recountClosedShift(ctx.db, ctx.device.storeId, shift.id, ctx.device.merchantId);
  return shiftSummary(ctx.db, ctx.device.storeId, shift.id);
}

/**
 * Offline cash that reaches the server after its shift was closed was in the drawer when the cashier
 * counted it, so the expected cash of the closed shift is worked out again to include it.
 */
export async function recountClosedShift(db: Kysely<DB>, storeId: string, shiftId: string, merchantId: string) {
  const summary = await shiftSummary(db, storeId, shiftId);
  await db
    .updateTable("cashier_shifts")
    .set({ expected_cash: summary.openingCash + summary.cashSales + summary.cashIn - summary.cashOut - summary.cashRefunds })
    .where("id", "=", shiftId)
    .where("store_id", "=", storeId)
    .where("status", "=", "closed")
    .execute();
  // The cash difference moved, so the shift's anomaly score is worked out again.
  await scoreClosedShiftSafely(db, merchantId, shiftId);
}

export async function currentShift(ctx: Pick<CounterContext, "db" | "device">) {
  const shift = await ctx.db
    .selectFrom("cashier_shifts")
    .select("id")
    .where("device_id", "=", ctx.device.id)
    .where("status", "=", "open")
    .executeTakeFirst();
  return shift ? shiftSummary(ctx.db, ctx.device.storeId, shift.id) : null;
}

/**
 * True when `p` is the first paid till payment (one with a shift) on its order or bill. "First" is by
 * `paid_at`, which for an offline payment is the device clock (CounterContext.at); `created_at` is the
 * same value and payment ids come from the device, so the server holds no receipt order to use instead.
 * That is acceptable: it only decides which shift's report carries the sale, never the cash each shift
 * expects; an offline payment older than the offline window is refused, which bounds any skew; and the
 * tiebreak on `id` makes the answer stable across reads.
 */
function firstTillPayment(column: "order_id" | "table_session_id") {
  const ref = sql.ref(`p2.${column}`);
  return sql<boolean>`NOT EXISTS (
    SELECT 1 FROM payments p2
    WHERE ${ref} = ${sql.ref(`p.${column}`)} AND p2.status = 'paid' AND p2.shift_id IS NOT NULL
      AND (coalesce(p2.paid_at, p2.created_at), p2.id) < (coalesce(p.paid_at, p.created_at), p.id)
  )`;
}

/** Everything the shift report shows. Expected cash is computed live while the shift is open. */
export async function shiftSummary(db: Kysely<DB>, storeId: string, shiftId: string) {
  const shift = await db
    .selectFrom("cashier_shifts as s")
    .innerJoin("memberships as m", "m.id", "s.opened_by")
    .innerJoin("users as u", "u.id", "m.user_id")
    .select([
      "s.id",
      "s.status",
      "s.device_id",
      "s.opened_by",
      "u.full_name as opened_by_name",
      "s.closed_by",
      "s.opening_cash",
      "s.expected_cash",
      "s.counted_cash",
      "s.cash_difference",
      "s.opened_at",
      "s.closed_at",
      "s.note",
      sql<string>`s.business_date::text`.as("business_date"),
    ])
    .where("s.id", "=", shiftId)
    .where("s.store_id", "=", storeId)
    .executeTakeFirst();
  if (!shift) throw notFound("Shift");

  // An order counts in exactly one shift: the shift that took it, or, for an order without a shift
  // (a guest's QR order paid at the till), the shift that took its first payment at the till. Any
  // other shift that takes money for it counts only the payment, never the order or the sale.
  // Each arm starts from an index (orders_shift, payments_shift), so the store's history is never scanned.
  // The orders and sales below and the "shift lain" payments read this one set (#481).
  const countedOrders = db
    .selectFrom("orders")
    .select("id")
    .where("shift_id", "=", shiftId)
    .where("store_id", "=", storeId)
    .union(
      db
        .selectFrom("payments as p")
        .innerJoin("orders as o", "o.id", "p.order_id")
        .select("o.id")
        .where("p.shift_id", "=", shiftId)
        .where("p.status", "=", "paid")
        .where("o.shift_id", "is", null)
        .where("o.store_id", "=", storeId)
        .where(firstTillPayment("order_id")),
    )
    .union(
      db
        .selectFrom("payments as p")
        .innerJoin("orders as o", "o.table_session_id", "p.table_session_id")
        .select("o.id")
        .where("p.shift_id", "=", shiftId)
        .where("p.status", "=", "paid")
        .where("o.shift_id", "is", null)
        .where("o.store_id", "=", storeId)
        .where(firstTillPayment("table_session_id")),
    );

  const [methods, terminals, movements, orders, otherShift, refunds] = await Promise.all([
    db
      .selectFrom("payments as p")
      .innerJoin("merchant_payment_methods as mpm", "mpm.id", "p.merchant_payment_method_id")
      .innerJoin("payment_methods as pm", "pm.code", "mpm.payment_method_code")
      .select([
        "pm.code",
        "pm.display_name",
        "pm.type",
        sql<number>`count(*)::int`.as("count"),
        sql<string>`sum(p.amount)`.as("amount"),
        // Given back since on these payments (QA round 1: gross and net side by side, labelled). Only a
        // `succeeded` refund is money that left; a `pending` one (EDC, QRIS) still waits in Studio "Refund
        // menunggu" (ADR-057) and is counted apart, never taken off the net (review of #312). Both read
        // `refunds_payment` (0069). A cash refund belongs to the shift whose drawer gave it (`r.shift_id`),
        // which carries it in `cashRefunds`; on an earlier shift's payment it is not on that shift's row,
        // so each sheet adds up and no refund shows twice (review 5566116602). A refund that left no
        // drawer (EDC, QRIS: no `shift_id`) stays with the payment's shift.
        sql<string>`coalesce(sum((SELECT sum(r.amount) FROM refunds r WHERE r.payment_id = p.id AND r.status = 'succeeded' AND (r.shift_id IS NULL OR r.shift_id = p.shift_id))), 0)`.as("refunded"),
        sql<string>`coalesce(sum((SELECT sum(r.amount) FROM refunds r WHERE r.payment_id = p.id AND r.status = 'pending' AND (r.shift_id IS NULL OR r.shift_id = p.shift_id))), 0)`.as("refund_pending"),
      ])
      .where("p.shift_id", "=", shiftId)
      .where("p.status", "=", "paid")
      .groupBy(["pm.code", "pm.display_name", "pm.type"])
      .orderBy("pm.code")
      .execute(),
    // Card payments per EDC machine, so each machine's settlement slip can be checked (ADR-055).
    db
      .selectFrom("payments as p")
      .innerJoin("merchant_payment_methods as mpm", "mpm.id", "p.merchant_payment_method_id")
      .innerJoin("payment_methods as pm", "pm.code", "mpm.payment_method_code")
      .leftJoin("store_edc_terminals as t", "t.id", "p.edc_terminal_id")
      .select(["t.id", "t.bank", "t.name", sql<number>`count(*)::int`.as("count"), sql<string>`sum(p.amount)`.as("amount")])
      .where("p.shift_id", "=", shiftId)
      .where("p.status", "=", "paid")
      .where("pm.type", "=", "card_present")
      .where("p.integration_id", "is", null)
      .groupBy(["t.id", "t.bank", "t.name"])
      .orderBy(sql`t.id IS NULL`)
      .orderBy("t.bank")
      .orderBy("t.name")
      .execute(),
    db
      .selectFrom("cash_movements")
      .select(["type", sql<string>`sum(amount)`.as("amount")])
      .where("shift_id", "=", shiftId)
      .groupBy("type")
      .execute(),
    db
      .selectFrom("orders")
      .select([
        sql<number>`count(*) FILTER (WHERE status <> 'cancelled')::int`.as("orders"),
        sql<number>`count(*) FILTER (WHERE status = 'cancelled')::int`.as("cancelled"),
        sql<string>`coalesce(sum(grand_total) FILTER (WHERE status <> 'cancelled'), 0)`.as("sales"),
        sql<string>`coalesce(sum(discount_total) FILTER (WHERE status <> 'cancelled'), 0)`.as("discounts"),
        // Kotor, charges and rounding, so the shift's lines add up to bersih as on the day close (#451).
        sql<string>`coalesce(sum(subtotal) FILTER (WHERE status <> 'cancelled'), 0)`.as("gross"),
        sql<string>`coalesce(sum(charge_total) FILTER (WHERE status <> 'cancelled'), 0)`.as("charges"),
        sql<string>`coalesce(sum(rounding_amount) FILTER (WHERE status <> 'cancelled'), 0)`.as("rounding"),
      ])
      .where("id", "in", countedOrders)
      // A test order (ADR-058) never counts in a shift.
      .where(realOrder("orders"))
      .executeTakeFirstOrThrow(),
    // Money this shift took for orders that count in another shift (taken there, or paid there first),
    // so the screen can say why the cash is here while the order and the sale are not.
    db
      .selectFrom("payments as p")
      .select([sql<number>`count(*)::int`.as("count"), sql<string>`coalesce(sum(p.amount), 0)`.as("amount")])
      .where("p.shift_id", "=", shiftId)
      .where("p.status", "=", "paid")
      // The shift's own money when the payment's order, or an order on the payment's bill, is one this
      // shift counts: the same set as the orders and sales above, so a split payment or a bill paid in parts
      // in the shift that counts the order is never "from another shift" (QA round 2, CTR-4, #481).
      .where((eb) =>
        eb.not(
          eb.exists(
            eb
              .selectFrom("orders as o")
              .select(sql<number>`1`.as("one"))
              .where("o.id", "in", countedOrders)
              .where((inner) => inner.or([inner("o.id", "=", inner.ref("p.order_id")), inner("o.table_session_id", "=", inner.ref("p.table_session_id"))])),
          ),
        ),
      )
      // Only money for a real order of this store: a payment with no order or bill is not for an order,
      // and a test order never counts in a shift (ADR-058), as in the orders query above. This is a
      // where of its own, so it cannot become a bare OR that Kysely would AND onto the conditions above:
      // `… AND NOT EXISTS (…) AND p.order_id IS NOT NULL OR p.table_session_id IS NOT NULL` read every
      // bill payment as another shift's (#481, review 5577507920 of #499).
      .where((eb) =>
        eb.exists(
          eb
            .selectFrom("orders as o")
            .select(sql<number>`1`.as("one"))
            .where("o.store_id", "=", storeId)
            .where(realOrder("o"))
            .where((inner) => inner.or([inner("o.id", "=", inner.ref("p.order_id")), inner("o.table_session_id", "=", inner.ref("p.table_session_id"))])),
        ),
      )
      .executeTakeFirstOrThrow(),
    // Cash given back out of this drawer for a void or cancel after payment (#158).
    db
      .selectFrom("refunds")
      .select([sql<number>`count(*)::int`.as("count"), sql<string>`coalesce(sum(amount), 0)`.as("amount")])
      .where("shift_id", "=", shiftId)
      .where("status", "=", "succeeded")
      .executeTakeFirstOrThrow(),
  ]);

  const cashSales = methods.filter((m) => m.type === "cash").reduce((sum, m) => sum + Number(m.amount), 0);
  const cashIn = Number(movements.find((m) => m.type === "cash_in")?.amount ?? 0);
  const cashOut = Number(movements.find((m) => m.type === "cash_out")?.amount ?? 0);
  const openingCash = Number(shift.opening_cash);
  const cashRefunds = Number(refunds.amount);
  const liveExpected = openingCash + cashSales + cashIn - cashOut - cashRefunds;

  return {
    id: shift.id,
    status: shift.status,
    deviceId: shift.device_id,
    businessDate: shift.business_date,
    openedBy: { membershipId: shift.opened_by, name: shift.opened_by_name },
    closedBy: shift.closed_by,
    openedAt: shift.opened_at,
    closedAt: shift.closed_at,
    note: shift.note,
    openingCash,
    cashSales,
    cashIn,
    cashOut,
    cashRefunds,
    cashRefundCount: refunds.count,
    expectedCash: shift.status === "closed" ? Number(shift.expected_cash) : liveExpected,
    countedCash: shift.counted_cash === null ? null : Number(shift.counted_cash),
    cashDifference: shift.cash_difference === null ? null : Number(shift.cash_difference),
    orderCount: orders.orders,
    cancelledOrderCount: orders.cancelled,
    /** `grossSales - discountTotal + chargeTotal + roundingTotal = salesTotal`, as on the day close (#451). */
    grossSales: Number(orders.gross),
    salesTotal: Number(orders.sales),
    discountTotal: Number(orders.discounts),
    chargeTotal: Number(orders.charges),
    roundingTotal: Number(orders.rounding),
    /**
     * Per method, what the shift's payments took (`amount`, gross, counting a payment for an order later
     * cancelled), what was given back on them since (`refunded`, money that left: `succeeded`) and what
     * still waits in Studio "Refund menunggu" (`refundPending`, EDC and QRIS; review of #312). `salesTotal`
     * is net: it leaves out cancelled orders and counts each order at its total after voids.
     */
    payments: methods.map((m) => ({
      method: m.code,
      name: m.display_name,
      type: m.type,
      count: m.count,
      amount: Number(m.amount),
      refunded: Number(m.refunded),
      refundPending: Number(m.refund_pending),
    })),
    /** Card payments per EDC machine; `terminalId` null holds card payments taken without one. */
    edcTerminals: terminals.map((t) => ({ terminalId: t.id, bank: t.bank, name: t.name, count: t.count, amount: Number(t.amount) })),
    /** Payments this shift took for orders that count in another shift; already inside `payments`. */
    otherShiftPayments: { count: otherShift.count, amount: Number(otherShift.amount) },
  };
}

export type ShiftSummary = Awaited<ReturnType<typeof shiftSummary>>;
