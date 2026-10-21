import { sql } from "kysely";
import { applyOrderToCrm } from "@/server/crm-bridge";
import { requirePermission } from "@/server/counter/auth";
import type { CounterContext } from "@/server/counter/context";
import { CounterError, notFound } from "@/server/counter/errors";
import { captureServerError } from "@/server/telemetry/posthog";
import { newReceiptToken, whatsAppReceiptsAvailable } from "./links";

/**
 * `unavailable`: no struk goes, for a reason a retry does not change (WhatsApp off, or a guest CRM will
 * not message). `table_bill`: the order is on a table's bill, which gets no struk until a bill receipt
 * page exists (#598). `failed`: the server could not make it now; the number is kept and a retry may work.
 */
export type CounterReceiptOutcome = "queued" | "already_sent" | "unavailable" | "table_bill" | "failed";

const PAID = new Set(["paid", "paid_by_partner"]);
/** A receipt message in these states went out or is about to: the same number again is not sent twice. */
const ON_ITS_WAY = new Set(["queued", "sending", "sent", "delivered", "read"]);

/**
 * "Kirim struk ke WA" on the Lunas screen (#402): one field for the receipt and the points. The number
 * goes onto the order, so the order's points follow it as with the cart's "No. HP pelanggan (poin)".
 *
 * The answer is what really happened (review of #592): `queued` only when the WhatsApp message is in
 * CRM's queue now. The order is applied to CRM in this transaction, as the relay would, and the
 * message's row is read back. WhatsApp not connected, or a guest CRM will not message (erased,
 * inactive, opted out), is `unavailable`; a CRM error is `failed` (review 5599799705: never blamed on
 * the guest's number). Either way the number is kept, the receipt row is rolled back, and nothing goes
 * out later. A struk is proof of payment, so an unpaid order is
 * refused (decision B of #595), and a test order sends nothing (ADR-058).
 */
export async function sendReceiptAtCounter(
  ctx: CounterContext,
  input: { orderId: string; phone: string },
  env: Record<string, string | undefined> = process.env,
): Promise<{ orderId: string; phone: string; receipt: CounterReceiptOutcome }> {
  requirePermission(ctx.actor, "order.create");
  const order = await ctx.db
    .selectFrom("orders")
    .select(["id", "is_test", "customer_phone", "payment_status", "table_session_id"])
    .where("id", "=", input.orderId)
    .where("merchant_id", "=", ctx.device.merchantId)
    .where("store_id", "=", ctx.device.storeId)
    .forUpdate()
    .executeTakeFirst();
  if (!order) throw notFound("Pesanan");
  if (order.is_test) throw new CounterError("invalid_state", "Pesanan uji tidak mengirim struk.", { reason: "test_order" });
  if (!PAID.has(order.payment_status)) throw new CounterError("invalid_state", "Struk dikirim setelah pesanan lunas.", { reason: "not_paid" });

  if (order.customer_phone !== input.phone) {
    // The order's CRM trigger announces the change, so the relay reads the new number.
    await ctx.db.updateTable("orders").set({ customer_phone: input.phone }).where("id", "=", order.id).execute();
  }
  const answer = (receipt: CounterReceiptOutcome) => ({ orderId: order.id, phone: input.phone, receipt });
  if (!whatsAppReceiptsAvailable(env)) return answer("unavailable");
  // Said as what it is, not as a problem with the guest's number (review 5599866030).
  if (order.table_session_id) return answer("table_bill");

  // The struk this order already has for this number, such as a web order's sent after payment: the
  // cashier is told it was asked for already, not that it cannot be sent (QA on #592).
  const dedupeKey = `receipt:${order.id}:${input.phone}`;
  const earlier = await ctx.db
    .selectFrom("crm_messages")
    .select("status")
    .where("merchant_id", "=", ctx.device.merchantId)
    .where("dedupe_key", "=", dedupeKey)
    .executeTakeFirst();
  if (earlier && ON_ITS_WAY.has(earlier.status)) return answer("already_sent");

  // Everything from here is undone when the message did not reach the queue; the number above stays.
  await sql`SAVEPOINT counter_receipt`.execute(ctx.db);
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
  if (!added) {
    await sql`RELEASE SAVEPOINT counter_receipt`.execute(ctx.db);
    return answer("already_sent");
  }
  let queued = false;
  let failed = false;
  try {
    await applyOrderToCrm(ctx.db, order.id, ctx.now);
    const message = await ctx.db
      .selectFrom("crm_messages")
      .select("status")
      .where("merchant_id", "=", ctx.device.merchantId)
      .where("dedupe_key", "=", dedupeKey)
      .executeTakeFirst();
    queued = message?.status === "queued";
  } catch (error) {
    failed = true;
    captureServerError(error, { service: "counter", tags: { command: "order.send_receipt", merchant_id: ctx.device.merchantId, store_id: ctx.device.storeId } });
  }
  if (!queued) {
    await sql`ROLLBACK TO SAVEPOINT counter_receipt`.execute(ctx.db);
    return answer(failed ? "failed" : "unavailable");
  }
  await sql`RELEASE SAVEPOINT counter_receipt`.execute(ctx.db);
  return answer("queued");
}
