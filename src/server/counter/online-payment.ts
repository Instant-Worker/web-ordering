import { EXPIRY_GRACE_MS, endPaymentForCounter, notFullyRefunded } from "@/server/payments/settlement";
import type { CounterContext } from "./context";
import { CounterError } from "./errors";

/**
 * Before the counter takes money for an order or changes it, while a guest may be paying it online
 * (ADR-034):
 * - paid online already: refused, the order needs no second payment (a payment that settled too late
 *   for the order and is refunded in full does not count);
 * - an open gateway payment within its time and grace (or held for fraud review): refused, because
 *   the gateway may still take the guest's money for the current total;
 * - an open gateway payment past its time and grace: ended here (endPaymentForCounter), in the
 *   command's transaction, and the counter goes ahead. The command first asked the gateway
 *   (checkOverduePayment), so a payment the guest did complete is already recorded as paid.
 *
 * Online orders are never on a table bill (placement puts only open-bill orders on one), so this
 * looks at one order. Callers hold that order's row lock, which opening an online payment takes too.
 */
export async function refuseWhilePayingOnline(ctx: CounterContext, orderId: string) {
  await refuseWhileCounterQrisOpen(ctx, "order_id", orderId);
  const payments = await ctx.db
    .selectFrom("payments as p")
    .innerJoin("orders as o", "o.id", "p.order_id")
    .select(["p.id", "p.status", "p.expires_at", "p.provider_fraud_status"])
    .where("o.id", "=", orderId)
    .where("o.merchant_id", "=", ctx.device.merchantId)
    .where("p.status", "in", ["pending", "paid"])
    .where("p.integration_id", "is not", null)
    // The guest's own checkout only: a QRIS the counter showed (device_id set) is a counter payment.
    .where("p.device_id", "is", null)
    .where(notFullyRefunded("p"))
    .execute();
  if (payments.some((p) => p.status === "paid")) {
    throw new CounterError("invalid_state", "Pesanan ini sudah dibayar online, jadi tidak perlu dibayar atau diubah di kasir.", { reason: "online_payment_paid" });
  }
  const open = payments.find((p) => p.status === "pending");
  if (!open) return;
  const overdue =
    open.expires_at !== null &&
    ctx.now.getTime() >= new Date(open.expires_at).getTime() + EXPIRY_GRACE_MS &&
    open.provider_fraud_status !== "challenge";
  if (!overdue) {
    throw new CounterError(
      "invalid_state",
      "Tamu sedang membayar pesanan ini secara online. Tunggu sampai pembayarannya selesai atau kedaluwarsa, lalu coba lagi.",
      { reason: "online_payment_open", expiresAt: open.expires_at },
    );
  }
  await endPaymentForCounter(ctx.db, open.id, "counter_after_expiry", ctx.now);
}

/**
 * A QRIS the counter is showing for this order or table bill and the guest may still pay (#154): the
 * bill cannot take another payment or change until it is paid, cancelled or expired, because the
 * gateway may still take the guest's money for its amount.
 */
export async function refuseWhileCounterQrisOpen(ctx: CounterContext, column: "order_id" | "table_session_id", id: string) {
  const open = await ctx.db
    .selectFrom("payments")
    .select(["id", "expires_at"])
    .where(column, "=", id)
    .where("status", "=", "pending")
    .where("integration_id", "is not", null)
    .where("device_id", "is not", null)
    .executeTakeFirst();
  if (open) {
    throw new CounterError("invalid_state", "QRIS untuk tagihan ini masih menunggu dibayar. Cek status atau batalkan QRIS-nya dulu.", {
      reason: "counter_qris_open",
      paymentId: open.id,
      expiresAt: open.expires_at,
    });
  }
}
