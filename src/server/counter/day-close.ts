import { sql, type Kysely } from "kysely";
import type { DB } from "@/server/db/types";
import { requirePermission, type CounterActor, type CounterDevice } from "./auth";
import { businessDate, loadStoreRuntime, type CounterContext } from "./context";
import { CounterError } from "./errors";
import { releaseOpenOrderHolds } from "./member-holds";

/*
 * End of day. `close_business_day()` (ADR-014) writes an immutable snapshot of the store's business
 * date; closing again later writes the next version. Counter can also show the same report live,
 * before closing, by running the close in a transaction that is rolled back.
 */

export async function closeDay(
  ctx: CounterContext,
  input: { businessDate?: string; note?: string; allowOpenShifts?: boolean },
) {
  requirePermission(ctx.actor, "report.close_day");
  const runtime = await loadStoreRuntime(ctx.db, ctx.device.storeId);
  const date = input.businessDate ?? businessDate(runtime, ctx.at);
  if (date > businessDate(runtime, ctx.now)) throw new CounterError("unprocessable", "Hari ini belum berjalan; tidak bisa ditutup.");

  const open = await ctx.db
    .selectFrom("cashier_shifts")
    .select(sql<number>`count(*)::int`.as("n"))
    .where("store_id", "=", ctx.device.storeId)
    .where("business_date", "=", sql<Date>`${date}::date`)
    .where("status", "=", "open")
    .executeTakeFirstOrThrow();
  if (open.n > 0 && !input.allowOpenShifts) {
    throw new CounterError("invalid_state", `Masih ada ${open.n} shift terbuka di hari ini. Tutup shift dulu, atau tutup hari tanpa shift itu.`, {
      reason: "open_shifts",
      openShifts: open.n,
    });
  }

  // Orders of the day still open give their member vouchers back (Hermes on #607).
  const releasedVoucherHolds = await releaseOpenOrderHolds(ctx, { businessDate: date });
  const row = await sql<{ id: string }>`
    SELECT close_business_day(${ctx.device.storeId}::uuid, ${date}::date, ${ctx.actor.membershipId}::uuid, 'console',
                              ${ctx.device.id}::uuid, ${input.note ?? null}) AS id`.execute(ctx.db);
  return { ...(await dayReport(ctx.db, ctx.device.storeId, row.rows[0].id)), releasedVoucherHolds };
}

class Rollback extends Error {
  constructor(readonly report: DayReport) {
    super("rollback");
  }
}

/** The report the store would get if it closed the day now. Nothing is saved. */
export async function previewDay(db: Kysely<DB>, device: CounterDevice, actor: CounterActor, date: string, now = new Date()) {
  requirePermission(actor, "report.read");
  const runtime = await loadStoreRuntime(db, device.storeId);
  if (date > businessDate(runtime, now)) throw new CounterError("unprocessable", "Tanggal ini belum berjalan.");
  try {
    await db.transaction().execute(async (trx) => {
      const row = await sql<{ id: string }>`
        SELECT close_business_day(${device.storeId}::uuid, ${date}::date, ${actor.membershipId}::uuid, 'console',
                                  ${device.id}::uuid, NULL) AS id`.execute(trx);
      throw new Rollback(await dayReport(trx, device.storeId, row.rows[0].id));
    });
  } catch (error) {
    if (error instanceof Rollback) return { ...error.report, id: null, version: null, preview: true };
    throw error;
  }
  throw new Error("unreachable");
}

/** The current closed report for a date, or null when the day was never closed. */
export async function latestClosing(db: Kysely<DB>, device: CounterDevice, actor: CounterActor, date: string) {
  requirePermission(actor, "report.read");
  const row = await db
    .selectFrom("latest_daily_closings")
    .select("id")
    .where("store_id", "=", device.storeId)
    .where("business_date", "=", sql<Date>`${date}::date`)
    .executeTakeFirst();
  return row?.id ? dayReport(db, device.storeId, row.id) : null;
}

export async function dayReport(db: Kysely<DB>, storeId: string, closingId: string) {
  const closing = await db
    .selectFrom("daily_closings as c")
    .leftJoin("memberships as m", "m.id", "c.closed_by")
    .leftJoin("users as u", "u.id", "m.user_id")
    .selectAll("c")
    .select(["u.full_name as closed_by_name", sql<string>`c.business_date::text`.as("date")])
    .where("c.id", "=", closingId)
    .where("c.store_id", "=", storeId)
    .executeTakeFirstOrThrow();
  const [payments, terminals, channels, cashiers, dishes] = await Promise.all([
    db.selectFrom("daily_closing_payments").selectAll().where("closing_id", "=", closingId).orderBy("payment_method_code").execute(),
    db
      .selectFrom("daily_closing_edc_terminals")
      .selectAll()
      .where("closing_id", "=", closingId)
      .orderBy(sql`edc_terminal_id IS NULL`)
      .orderBy("bank")
      .orderBy("terminal_name")
      .execute(),
    db.selectFrom("daily_closing_channels").selectAll().where("closing_id", "=", closingId).orderBy("channel").orderBy("source").execute(),
    db.selectFrom("daily_closing_cashiers").selectAll().where("closing_id", "=", closingId).orderBy("cashier_name").execute(),
    db.selectFrom("daily_closing_dishes").selectAll().where("closing_id", "=", closingId).orderBy("qty", "desc").orderBy("dish_name").execute(),
  ]);
  const n = (value: unknown) => Number(value);
  return {
    id: closing.id as string | null,
    version: closing.version as number | null,
    preview: false,
    businessDate: closing.date,
    closedAt: closing.closed_at,
    closedBy: closing.closed_by_name,
    closedVia: closing.closed_via,
    note: closing.note,
    orderCount: closing.order_count,
    cancelledOrderCount: closing.cancelled_order_count,
    guestCount: closing.guest_count,
    grossSales: n(closing.gross_sales),
    discountTotal: n(closing.discount_total),
    chargeTotal: n(closing.charge_total),
    roundingTotal: n(closing.rounding_total),
    netSales: n(closing.net_sales),
    paidTotal: n(closing.paid_total),
    refundCount: closing.refund_count,
    refundTotal: n(closing.refund_total),
    voidItemCount: closing.void_item_count,
    voidAmount: n(closing.void_amount),
    shiftCount: closing.shift_count,
    openShiftCount: closing.open_shift_count,
    cashExpected: n(closing.cash_expected),
    cashCounted: n(closing.cash_counted),
    cashDifference: n(closing.cash_difference),
    /** Cash the drawers of shifts still open should hold; not part of the expected/counted difference. */
    openShiftCashExpected: n(closing.open_shift_cash_expected),
    payments: payments.map((p) => ({
      method: p.payment_method_code,
      name: p.display_name,
      count: p.payment_count,
      amount: n(p.amount),
      feeAmount: n(p.fee_amount),
      refundAmount: n(p.refund_amount),
    })),
    /** Card payments per EDC machine as frozen in the closing (ADR-055); `terminalId` null is "tanpa terminal". */
    edcTerminals: terminals.map((t) => ({
      terminalId: t.edc_terminal_id,
      bank: t.bank,
      name: t.terminal_name,
      count: t.payment_count,
      amount: n(t.amount),
      refundAmount: n(t.refund_amount),
    })),
    channels: channels.map((c) => ({ channel: c.channel, source: c.source, orderCount: c.order_count, netSales: n(c.net_sales) })),
    cashiers: cashiers.map((c) => ({
      membershipId: c.membership_id,
      name: c.cashier_name,
      shiftCount: c.shift_count,
      orderCount: c.order_count,
      netSales: n(c.net_sales),
      paymentTotal: n(c.payment_total),
      cashExpected: n(c.cash_expected),
      cashCounted: n(c.cash_counted),
      cashDifference: n(c.cash_difference),
    })),
    dishes: dishes.map((d) => ({ dishId: d.dish_id, name: d.dish_name, qty: d.qty, amount: n(d.amount) })),
  };
}

export type DayReport = Awaited<ReturnType<typeof dayReport>>;
