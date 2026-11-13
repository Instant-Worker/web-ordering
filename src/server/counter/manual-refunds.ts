import type { Json } from "@/server/db/types";
import { requirePermission } from "./auth";
import type { CounterContext } from "./context";
import { CounterError, notFound } from "./errors";

/*
 * "Refund manual" at the till (PAY-09, R-PB9-04/05). A card or QRIS payment cannot go back through the
 * gateway (Singapay QRIS has no refund API), so its refund waits as `pending` until staff return the money
 * by hand. Studio lists them under Pembayaran > Refund menunggu; this is the same list for the store of the
 * device, so the cashier who sees the guest at the till can mark it done. Holders of `payment.config` only,
 * as in Studio. Marking is audited with who, when and which device; a second mark changes nothing.
 */

export interface ManualRefundView {
  id: string;
  orderNo: string;
  amount: number;
  reason: string;
  method: string;
  createdAt: Date;
}

const PERMISSION = "payment.config";

const pending = (ctx: Pick<CounterContext, "db" | "device">) =>
  ctx.db
    .selectFrom("refunds as r")
    .innerJoin("orders as o", "o.id", "r.order_id")
    .innerJoin("payments as p", "p.id", "r.payment_id")
    .innerJoin(
      "merchant_payment_methods as mpm",
      "mpm.id",
      "p.merchant_payment_method_id",
    )
    .innerJoin("payment_methods as pm", "pm.code", "mpm.payment_method_code")
    .select([
      "r.id",
      "r.amount",
      "r.reason",
      "r.created_at",
      "o.order_no",
      "pm.display_name as method",
    ])
    .where("o.merchant_id", "=", ctx.device.merchantId)
    .where("o.store_id", "=", ctx.device.storeId);

/** The store's refunds waiting for staff, oldest first. */
export async function listManualRefunds(
  ctx: Pick<CounterContext, "db" | "device" | "actor">,
): Promise<ManualRefundView[]> {
  requirePermission(ctx.actor, PERMISSION);
  const rows = await pending(ctx)
    .where("r.status", "=", "pending")
    .orderBy("r.created_at")
    .orderBy("r.id")
    .limit(200)
    .execute();
  return rows.map((row) => ({
    id: row.id,
    orderNo: row.order_no,
    amount: Number(row.amount),
    reason: row.reason,
    method: row.method,
    createdAt: row.created_at,
  }));
}

/** Says the money was returned to the guest. Marked twice (two tills, a replay) answers with the refund as it is. */
export async function completeManualRefund(
  ctx: CounterContext,
  input: { refundId: string },
): Promise<ManualRefundView & { status: "succeeded" }> {
  requirePermission(ctx.actor, PERMISSION);
  const row = await pending(ctx)
    .select("r.status")
    .where("r.id", "=", input.refundId)
    .forUpdate("r")
    .executeTakeFirst();
  if (!row) throw notFound("Refund");
  if (row.status !== "pending" && row.status !== "succeeded")
    throw new CounterError(
      "invalid_state",
      "Refund ini tidak menunggu dikembalikan.",
    );
  const view = {
    id: row.id,
    orderNo: row.order_no,
    amount: Number(row.amount),
    reason: row.reason,
    method: row.method,
    createdAt: row.created_at,
    status: "succeeded" as const,
  };
  if (row.status === "succeeded") return view;
  await ctx.db
    .updateTable("refunds")
    .set({ status: "succeeded", completed_at: ctx.at })
    .where("id", "=", row.id)
    .where("status", "=", "pending")
    .execute();
  await ctx.db
    .insertInto("settings_audit_log")
    .values({
      merchant_id: ctx.device.merchantId,
      store_id: ctx.device.storeId,
      table_name: "refunds",
      record_id: row.id,
      changed_by: ctx.actor.membershipId,
      changed_via: "counter",
      device_id: ctx.device.id,
      old_value: JSON.stringify({ status: "pending" }) as unknown as Json,
      new_value: JSON.stringify({
        status: "succeeded",
        completed_at: ctx.at.toISOString(),
        order_no: row.order_no,
        amount: Number(row.amount),
      }) as unknown as Json,
      created_at: ctx.at,
    })
    .execute();
  return view;
}
