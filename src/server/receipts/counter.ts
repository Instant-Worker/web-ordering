import { sql } from "kysely";
import { applyOrderToCrm } from "@/server/crm-bridge";
import { maskPhone } from "@/server/crm/contact";
import { crmDb } from "@/server/crm/db";
import { requeueFailedMessage } from "@/server/crm/messaging";
import { requirePermission } from "@/server/counter/auth";
import type { CounterContext } from "@/server/counter/context";
import { CounterError, notFound } from "@/server/counter/errors";
import { captureServerError } from "@/server/telemetry/posthog";
import { newReceiptToken, whatsAppReceiptsAvailable } from "./links";
import { orderReceiptGate, receiptDedupeKey, receiptStep, REFUSAL_TEXT } from "./state";
import { PROVEN_ORIGINS, recordCustomerNumberEvent } from "@/server/counter/member-events";

/**
 * `unavailable`: no struk goes, for a reason a retry does not change (WhatsApp off, or a guest CRM will
 * not message). `table_bill`: the order is on a table's bill, whose struk is the bill's own and goes by itself
 * once the bill is paid (#598), never from a tap. `failed`: the server could not make it now; the number is kept and a retry may work.
 */
export type CounterReceiptOutcome = "queued" | "already_sent" | "unavailable" | "table_bill" | "failed";

/**
 * "Kirim struk ke WA" on the Lunas screen (#402): one field for the receipt and the points. The number
 * goes onto the order, so the order's points follow it as with the cart's "No. HP pelanggan (poin)".
 *
 * Both decisions are the shared resolver's (src/server/receipts/state.ts), the same the relay uses for
 * web and QR orders: `orderReceiptGate` for the order, `receiptStep` for the message this order already
 * has for this number. The answer is what really happened (review of #592): `queued` only when the
 * WhatsApp message is in CRM's queue now. Everything that could put it there runs inside a savepoint
 * and is rolled back when it did not, so no receipt row, token or moved-aside message outlives a
 * struk that is not on its way; the number stays.
 */
export async function sendReceiptAtCounter(
  ctx: CounterContext,
  input: { orderId: string; phone?: string; orderPhone?: boolean },
  env: Record<string, string | undefined> = process.env,
): Promise<{ orderId: string; phone: string; receipt: CounterReceiptOutcome; numberKept?: boolean }> {
  requirePermission(ctx.actor, "order.create");
  const merchantId = ctx.device.merchantId;
  const order = await ctx.db
    .selectFrom("orders")
    .select(["id", "is_test", "status", "customer_phone", "customer_phone_origin", "shift_id", "payment_status", "table_session_id"])
    .where("id", "=", input.orderId)
    .where("merchant_id", "=", merchantId)
    .where("store_id", "=", ctx.device.storeId)
    .forUpdate()
    .executeTakeFirst();
  if (!order) throw notFound("Pesanan");
  const gate = orderReceiptGate(
    { isTest: order.is_test, status: order.status, paymentStatus: order.payment_status, tableSessionId: order.table_session_id },
    whatsAppReceiptsAvailable(env),
  );
  if (gate !== "due" && gate !== "whatsapp_off" && gate !== "table_bill") {
    throw new CounterError("invalid_state", REFUSAL_TEXT[gate], { reason: gate });
  }

  // Paying from Pesanan (#606): the number already on the order, which the till has only masked. The
  // answer names it masked too, so a number proved by a member QR never reaches the till (#403).
  const phone = input.orderPhone ? order.customer_phone : (input.phone ?? null);
  if (!phone) {
    throw new CounterError("invalid_input", input.orderPhone ? "Pesanan ini belum punya nomor HP. Ketik nomornya." : "Isi nomor HP dulu.", { field: "phone" });
  }
  // A number the guest proved stays the order's (QA M1 on #610), and so does one on an order that is
  // completed already (its points are earned): the struk still goes to the number typed, the points stay
  // where they are, and the answer says so (`numberKept`). Giving an order with no number its first one,
  // or replacing an unproven one before completion, is the cashier's: an event, and a replacement an
  // audit row too.
  const proven = order.customer_phone_origin !== null && PROVEN_ORIGINS.has(order.customer_phone_origin);
  const locked = Boolean(order.customer_phone) && (proven || order.status === "completed");
  const numberKept = order.customer_phone !== phone && locked;
  if (order.customer_phone !== phone && !locked) {
    // The order's CRM trigger announces the change, so the relay reads the new number.
    await ctx.db.updateTable("orders").set({ customer_phone: phone, customer_phone_origin: "cashier" }).where("id", "=", order.id).execute();
    await recordCustomerNumberEvent(ctx, {
      orderId: order.id,
      source: "receipt",
      orderShiftId: order.shift_id,
      phoneMasked: maskPhone(phone),
      previousPhoneMasked: order.customer_phone ? maskPhone(order.customer_phone) : null,
    });
  }
  const shown = input.orderPhone ? maskPhone(phone) : phone;
  const answer = (receipt: CounterReceiptOutcome) => ({ orderId: order.id, phone: shown, receipt, ...(numberKept ? { numberKept: true as const } : {}) });
  if (gate === "whatsapp_off") return answer("unavailable");
  // Said as what it is, not as a problem with the guest's number (review 5599866030).
  if (gate === "table_bill") return answer("table_bill");

  const dedupeKey = receiptDedupeKey(order.id, phone);
  const message = () => ctx.db.selectFrom("crm_messages").select(["id", "status"]).where("merchant_id", "=", merchantId).where("dedupe_key", "=", dedupeKey);
  // Locked: the sender or a delivery receipt cannot move it between this read and the step below.
  const earlier = await message().forUpdate().executeTakeFirst();
  let step = receiptStep(earlier, "cashier");
  // Queued, being sent, sent, delivered or read, such as a web order's struk after payment (QA on #592).
  if (step === "keep") return answer("already_sent");
  if (step === "requeue") {
    // The same row, so the same link and token (review 5600712399), only if CRM would still send it
    // (review 5601641416). A row CRM would not send, such as one whose guest was erased since, is asked
    // again from the start like a held-back one, so CRM's rules answer, honestly.
    if ((await requeueFailedMessage(crmDb(ctx.db), merchantId, earlier!.id, ctx.now)) === "queued") return answer("queued");
    step = "replace";
  }

  await sql`SAVEPOINT counter_receipt`.execute(ctx.db);
  if (step === "replace") {
    // Held back before (suppressed): moved aside under its own key, kept for the record, so the key is
    // free for a new try. Rolled back with the rest when CRM holds it back again.
    await ctx.db
      .updateTable("crm_messages")
      .set({ dedupe_key: `${dedupeKey}:held:${earlier!.id}` })
      .where("merchant_id", "=", merchantId)
      .where("id", "=", earlier!.id)
      .execute();
  }
  // One row per order and number; a tap again refreshes it, so the relay's one-day window counts from
  // this tap. Its token stays, so a link sent before still opens.
  await ctx.db
    .insertInto("order_receipts")
    .values({
      merchant_id: merchantId,
      store_id: ctx.device.storeId,
      order_id: order.id,
      token: newReceiptToken(),
      phone,
      requested_by: ctx.actor.membershipId,
      created_at: ctx.now,
    })
    .onConflict((oc) => oc.columns(["order_id", "phone"]).doUpdateSet({ created_at: ctx.now, requested_by: ctx.actor.membershipId }))
    .execute();
  let queued = false;
  let failed = false;
  try {
    await applyOrderToCrm(ctx.db, order.id, ctx.now);
    queued = (await message().executeTakeFirst())?.status === "queued";
  } catch (error) {
    failed = true;
    captureServerError(error, { service: "counter", tags: { command: "order.send_receipt", merchant_id: merchantId, store_id: ctx.device.storeId } });
  }
  if (!queued) {
    await sql`ROLLBACK TO SAVEPOINT counter_receipt`.execute(ctx.db);
    return answer(failed ? "failed" : "unavailable");
  }
  await sql`RELEASE SAVEPOINT counter_receipt`.execute(ctx.db);
  return answer("queued");
}
