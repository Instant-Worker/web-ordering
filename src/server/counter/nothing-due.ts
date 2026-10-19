import { takeOrderIngredients } from "@/server/costing/deduction";
import { enqueueOrderPush } from "@/server/pos/jobs";
import type { CounterContext } from "./context";
import { paidAmount, releaseAwaitingKitchen, settle } from "./payments";
import { printKitchenTickets } from "./printing";

/*
 * Its own module so that orders.ts, which calls it after a void or a discount, does not import
 * payments.ts, which imports orders.ts (review of #454).
 */

/**
 * A guest order waiting for its payment at the counter that a change left with nothing to pay (#442,
 * review of #454): a comp of the whole order, or a void of what the part payments did not cover. No
 * payment can settle it any more (`Tagihan ini sudah lunas`), so the change releases it: when payments
 * cover the new total it is settled as the last payment would have settled it; at Rp0 with nothing
 * paid it goes to the kitchen as an Rp0 order does when placed. Runs in the change's transaction,
 * after the reprice; does nothing for any other order.
 */
export async function releaseIfNothingDue(ctx: CounterContext, orderId: string): Promise<void> {
  const order = await ctx.db
    .selectFrom("orders")
    .select(["id", "status", "grand_total", "kitchen_awaits_payment"])
    .where("id", "=", orderId)
    .where("store_id", "=", ctx.device.storeId)
    .executeTakeFirst();
  if (!order?.kitchen_awaits_payment || order.status === "cancelled" || order.status === "expired") return;
  const paid = await paidAmount(ctx, "order_id", order.id);
  if (Number(order.grand_total) - paid > 0) return;
  if (paid > 0) return settle(ctx, { kind: "order", id: order.id });
  if (!(await releaseAwaitingKitchen(ctx, order.id))) return;
  await takeOrderIngredients(ctx.db, ctx.device.merchantId, order.id);
  await printKitchenTickets(ctx, { orderId: order.id });
  await enqueueOrderPush(ctx.db, order.id);
}
