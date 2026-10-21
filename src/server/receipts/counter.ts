import { sql } from "kysely";
import { requirePermission } from "@/server/counter/auth";
import type { CounterContext } from "@/server/counter/context";
import { CounterError, notFound } from "@/server/counter/errors";
import { newReceiptToken, whatsAppReceiptsAvailable } from "./links";

export type CounterReceiptOutcome = "queued" | "already_sent" | "unavailable";

/**
 * "Kirim struk ke WA" on the Lunas screen (#402): one field for the receipt and the points. The number
 * goes onto the order, so the order's points follow it as with the cart's "No. HP pelanggan (poin)".
 * When WhatsApp can send, a receipt row with its own token is added, once per order and number; the
 * CRM relay then queues the message. When it cannot, only the number is kept ("Struk WA belum aktif"),
 * and no receipt goes out later either. A test order sends nothing (ADR-058).
 */
export async function sendReceiptAtCounter(
  ctx: CounterContext,
  input: { orderId: string; phone: string },
  env: Record<string, string | undefined> = process.env,
): Promise<{ orderId: string; phone: string; receipt: CounterReceiptOutcome }> {
  requirePermission(ctx.actor, "order.create");
  const order = await ctx.db
    .selectFrom("orders")
    .select(["id", "is_test", "customer_phone"])
    .where("id", "=", input.orderId)
    .where("merchant_id", "=", ctx.device.merchantId)
    .where("store_id", "=", ctx.device.storeId)
    .forUpdate()
    .executeTakeFirst();
  if (!order) throw notFound("Pesanan");
  if (order.is_test) throw new CounterError("invalid_state", "Pesanan uji tidak mengirim struk.", { reason: "test_order" });

  if (order.customer_phone !== input.phone) {
    // The order's CRM trigger announces the change, so the relay reads the new number.
    await ctx.db.updateTable("orders").set({ customer_phone: input.phone }).where("id", "=", order.id).execute();
  }
  if (!whatsAppReceiptsAvailable(env)) return { orderId: order.id, phone: input.phone, receipt: "unavailable" };

  const added = await ctx.db
    .insertInto("order_receipts")
    .values({
      merchant_id: ctx.device.merchantId,
      store_id: ctx.device.storeId,
      order_id: order.id,
      token: newReceiptToken(),
      phone: input.phone,
      requested_by: ctx.actor.membershipId,
      created_at: ctx.now,
    })
    .onConflict((oc) => oc.columns(["order_id", "phone"]).doNothing())
    .returning("id")
    .executeTakeFirst();
  if (!added) return { orderId: order.id, phone: input.phone, receipt: "already_sent" };
  // The same number as before changes no order column, so the relay is told about the receipt here.
  await ctx.db
    .insertInto("event_outbox")
    .values({ merchant_id: ctx.device.merchantId, payload: sql`jsonb_build_object('type', 'order.changed', 'order_id', ${order.id}::uuid)` })
    .execute();
  return { orderId: order.id, phone: input.phone, receipt: "queued" };
}
