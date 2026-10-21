import { randomUUID } from "node:crypto";
import { sql } from "kysely";
import { keptAmount } from "@/server/payments/settlement";
import { requireOpenShift, type CounterContext } from "./context";
import { CounterError } from "./errors";
import { shiftSummary } from "./shifts";

/*
 * Void and cancel after payment (#158 unit 3, ADR-057). When a void or cancel lowers what an order (or
 * its table bill) owes below what was paid for it, the difference goes back to the guest, "kembalikan
 * uang", taken from the payments newest first:
 *
 * - Cash: a `succeeded` refund on the shift open on this device. It leaves that drawer, so the shift's
 *   expected cash goes down by it (shifts.ts, and close_business_day since 0057).
 * - Any other payment (EDC, QRIS through the gateway): a `pending` refund. Staff return the money by
 *   hand, in the EDC or the gateway's dashboard, and mark it done in Studio "Refund menunggu"
 *   (ADR-034). Servana never calls a refund API.
 *
 * The database refuses a refund over what a payment still keeps (check_refund_total). `refund_items`
 * name the voided lines, with the refund split over them by value, up to what the change released
 * (`attributeRefunds`). The caller holds the order's lock
 * and runs inside the command's transaction, so a replay or a concurrent void cannot refund twice.
 */

export const REFUND_PIN_MESSAGE = "Pengembalian uang perlu PIN manajer.";
export const REFUND_OFFLINE_MESSAGE = "Internet putus. Pengembalian uang hanya bisa saat online.";

export interface PaidTarget {
  kind: "order" | "session";
  id: string;
}

/** The payment target of an order: its table bill when it is on one, else the order itself. */
export function paymentTarget(order: { id: string; table_session_id: string | null }): PaidTarget {
  return order.table_session_id ? { kind: "session", id: order.table_session_id } : { kind: "order", id: order.id };
}

/** Paid payments that still keep money for the target, newest first, with what each keeps and whether it was cash. */
async function keptPayments(ctx: Pick<CounterContext, "db" | "device">, target: PaidTarget, lock = true) {
  const rows = await ctx.db
    .selectFrom("payments as p")
    .innerJoin("merchant_payment_methods as mpm", "mpm.id", "p.merchant_payment_method_id")
    .innerJoin("payment_methods as pm", "pm.code", "mpm.payment_method_code")
    .select(["p.id", "pm.type", "p.integration_id", keptAmount("p").as("kept")])
    .where(target.kind === "order" ? "p.order_id" : "p.table_session_id", "=", target.id)
    .where("p.status", "=", "paid")
    .where("mpm.merchant_id", "=", ctx.device.merchantId)
    .orderBy(sql`coalesce(p.paid_at, p.created_at)`, "desc")
    .orderBy("p.id", "desc")
    // The payment rows are locked so a payment and a refund on one bill queue behind each other; a
    // read for display only (the member view's `removable`) takes no lock.
    .$if(lock, (q) => q.forUpdate("p"))
    .execute();
  return rows
    .map((row) => ({ id: row.id, kept: Number(row.kept), cash: row.type === "cash" && row.integration_id === null }))
    .filter((row) => row.kept > 0);
}

/** True when money was taken for the order or its bill and not all of it has gone back. */
export async function isPaid(ctx: Pick<CounterContext, "db" | "device">, order: { id: string; table_session_id: string | null }, lock = true): Promise<boolean> {
  return (await keptPayments(ctx, paymentTarget(order), lock)).length > 0;
}

/** What the target owes now: the order's total (nothing once cancelled), or the bill's. */
async function owed(ctx: CounterContext, target: PaidTarget): Promise<number> {
  if (target.kind === "session") {
    const row = await ctx.db.selectFrom("table_sessions").select("grand_total").where("id", "=", target.id).executeTakeFirstOrThrow();
    return Number(row.grand_total);
  }
  const row = await ctx.db.selectFrom("orders").select(["grand_total", "status"]).where("id", "=", target.id).executeTakeFirstOrThrow();
  return row.status === "cancelled" ? 0 : Number(row.grand_total);
}

/** What the order (or its bill) now holds above what it owes; zero or less when nothing goes back. */
export async function overpaid(ctx: CounterContext, order: { id: string; table_session_id: string | null }): Promise<number> {
  const target = paymentTarget(order);
  const kept = (await keptPayments(ctx, target)).reduce((sum, p) => sum + p.kept, 0);
  return kept - (await owed(ctx, target));
}

/** Cuts `total` over `weights` so the parts add up to it exactly; the last part takes the remainder. */
export function splitByWeight(total: number, weights: readonly number[]): number[] {
  const sum = weights.reduce((a, b) => a + b, 0);
  if (sum <= 0) return weights.map((_, i) => (i === weights.length - 1 ? total : 0));
  let given = 0;
  return weights.map((w, i) => {
    if (i === weights.length - 1) return total - given;
    const part = Math.floor((total * w) / sum);
    given += part;
    return part;
  });
}

/**
 * Which voided lines each refund gives back (review of #235). A refund on a bill can be larger than what
 * this change released (the bill already held more than it owed), so only `released`, the drop in this
 * order's total, is named on the lines, split by their value (their share of tax and charges included).
 * It is cut once over all the refunds, newest payment first; what is left of a refund names no line.
 * Returns, per refund, one amount per line.
 */
export function attributeRefunds(refunds: readonly number[], values: readonly number[], released: number): number[][] {
  const named = Math.max(0, Math.min(released, refunds.reduce((a, b) => a + b, 0)));
  const left = values.length ? splitByWeight(named, values) : [];
  return refunds.map((amount) => {
    let todo = amount;
    return left.map((line, i) => {
      const part = Math.min(line, todo);
      left[i] -= part;
      todo -= part;
      return part;
    });
  });
}

export interface RefundView {
  id: string;
  paymentId: string;
  amount: number;
  status: "succeeded" | "pending";
  cash: boolean;
}

/**
 * Refunds what the order (or its bill) now holds above what it owes, after a void or cancel. Returns
 * the refunds written, none when nothing was overpaid. `voidedItemIds` are the voided top-level rows
 * of this change, for `refund_items`; `order` is the row as it was before the change (its `grand_total`).
 */
export async function refundOverpayment(
  ctx: CounterContext,
  order: { id: string; table_session_id: string | null; grand_total: string | number },
  input: { reason: string; approvalId: string | null; voidedItemIds: readonly string[] },
): Promise<RefundView[]> {
  const target = paymentTarget(order);
  const payments = await keptPayments(ctx, target);
  const kept = payments.reduce((sum, p) => sum + p.kept, 0);
  const excess = kept - (await owed(ctx, target));
  if (excess <= 0) return [];

  // Newest payment first, each giving back what it keeps until the difference is covered.
  const plan: { payment: (typeof payments)[number]; amount: number }[] = [];
  let left = excess;
  for (const payment of payments) {
    if (left <= 0) break;
    const amount = Math.min(payment.kept, left);
    left -= amount;
    plan.push({ payment, amount });
  }

  // Cash goes back out of a drawer that is open now, and never more than it holds (as with cash out).
  const cash = plan.filter((p) => p.payment.cash).reduce((sum, p) => sum + p.amount, 0);
  const shift = cash > 0 ? await requireOpenShift(ctx) : null;
  if (shift) {
    const { expectedCash } = await shiftSummary(ctx.db, ctx.device.storeId, shift.id);
    if (cash > expectedCash) {
      throw new CounterError("unprocessable", "Uang di laci tidak cukup untuk pengembalian ini. Catat kas masuk dulu.", { expectedCash, refund: cash });
    }
  }

  // Each voided line's value, with its customizations, to split the refund over the lines.
  const rows = input.voidedItemIds.length
    ? await ctx.db
        .selectFrom("order_items")
        .select(["id", "parent_order_item_id", "depth", "qty", "line_total", "sort_order"])
        .where("order_id", "=", order.id)
        .execute()
    : [];
  const topOf = new Map<string, string>();
  for (const row of [...rows].sort((a, b) => a.depth - b.depth)) {
    topOf.set(row.id, row.parent_order_item_id ? (topOf.get(row.parent_order_item_id) ?? row.parent_order_item_id) : row.id);
  }
  const voided = new Set(input.voidedItemIds);
  const lines = rows
    .filter((row) => row.depth === 0 && voided.has(row.id))
    .sort((a, b) => a.sort_order - b.sort_order || a.id.localeCompare(b.id))
    .map((row) => ({
      id: row.id,
      qty: row.qty,
      value: rows.filter((r) => topOf.get(r.id) === row.id).reduce((sum, r) => sum + Number(r.line_total), 0),
    }));

  const out: RefundView[] = [];
  // What this change released: the order's total before it, less what the order owes now.
  const now = await ctx.db.selectFrom("orders").select(["status", "grand_total"]).where("id", "=", order.id).executeTakeFirstOrThrow();
  const owesNow = now.status === "cancelled" ? 0 : Number(now.grand_total);
  const named = attributeRefunds(
    plan.map((p) => p.amount),
    lines.map((line) => Number(line.value)),
    Number(order.grand_total) - owesNow,
  );
  for (const [n, { payment, amount }] of plan.entries()) {
    const id = randomUUID();
    const status = payment.cash ? "succeeded" : "pending";
    await ctx.db
      .insertInto("refunds")
      .values({
        id,
        order_id: order.id,
        table_session_id: order.table_session_id,
        payment_id: payment.id,
        amount,
        reason: input.reason,
        status,
        requested_by: ctx.actor.membershipId,
        approval_id: input.approvalId,
        shift_id: payment.cash ? shift!.id : null,
        created_at: ctx.at,
        completed_at: payment.cash ? ctx.at : null,
      })
      .execute();
    const items = lines.map((line, i) => ({ refund_id: id, order_item_id: line.id, qty: line.qty, amount: named[n][i] })).filter((item) => item.amount > 0);
    if (items.length) await ctx.db.insertInto("refund_items").values(items).execute();
    out.push({ id, paymentId: payment.id, amount, status, cash: payment.cash });
  }

  // Everything paid went back: refunded; part of it: partially refunded (still pushable to the POS). On
  // a bill only the order changed is marked, by what it owes itself: its siblings were paid in full and
  // untouched (review of #235), and the bill's own state is the session's.
  if (target.kind === "order") {
    const keeps = kept - excess;
    await ctx.db
      .updateTable("orders")
      .set({ payment_status: keeps > 0 ? "partially_refunded" : "refunded" })
      .where("id", "=", order.id)
      .where("merchant_id", "=", ctx.device.merchantId)
      .execute();
  } else {
    await ctx.db
      .updateTable("orders")
      .set({ payment_status: owesNow === 0 ? "refunded" : "partially_refunded" })
      .where("id", "=", order.id)
      .where("merchant_id", "=", ctx.device.merchantId)
      .where("payment_status", "in", ["paid", "partially_refunded"])
      .execute();
  }
  return out;
}

/** The PIN is always needed to give money back, from holders of the permission too (owner decision, #158). */
export function refundPinRule(ctx: CounterContext): { message: string; details: Record<string, unknown> } {
  if (ctx.offline) throw new CounterError("forbidden", REFUND_OFFLINE_MESSAGE, { reason: "offline_refund" });
  return { message: REFUND_PIN_MESSAGE, details: { refund: true } };
}

/**
 * "Ubah di POS" (ADR-057): a void or cancel of an order the POS already has adds a row for a manager to
 * change it there by hand. No ESB void endpoint is known (assumption), so nothing is sent.
 */
export async function flagForPos(ctx: CounterContext, orderId: string, kind: "void" | "cancel", detail: string) {
  const pushed = await ctx.db
    .selectFrom("integration_jobs")
    .select("id")
    .where("entity_type", "=", "order")
    .where("entity_id", "=", orderId)
    .where("action", "=", "push_order")
    .where((eb) => eb.or([eb("status", "=", "succeeded"), eb("external_ref", "is not", null)]))
    .executeTakeFirst();
  if (!pushed) return;
  await ctx.db
    .insertInto("pos_followups")
    .values({
      merchant_id: ctx.device.merchantId,
      store_id: ctx.device.storeId,
      order_id: orderId,
      kind,
      detail: detail.slice(0, 500),
      created_by: ctx.actor.membershipId,
      created_at: ctx.at,
    })
    .execute();
}
