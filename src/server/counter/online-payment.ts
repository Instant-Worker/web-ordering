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
  const { block, overdueId } = await payingOnlineBlock(ctx, orderId);
  if (block) throw blockError(block);
  if (overdueId) await endPaymentForCounter(ctx.db, overdueId, "counter_after_expiry", ctx.now);
}

/** Why the counter may not take money for or change a bill now, as `CounterError` would carry it. */
export interface ChangeBlock {
  code: "invalid_state";
  message: string;
  details: Record<string, unknown>;
}

export function blockError(block: ChangeBlock): CounterError {
  return new CounterError(block.code, block.message, block.details);
}

/**
 * What `refuseWhilePayingOnline` decides, read only: the refusal, or the overdue gateway payment it
 * would end before going ahead. The member view answers `removable` with this (Hermes on #607), so it
 * never promises what the command refuses.
 */
export async function payingOnlineBlock(
  ctx: Pick<CounterContext, "db" | "device" | "now">,
  orderId: string,
): Promise<{ block: ChangeBlock | null; overdueId?: string }> {
  const qris = await counterQrisBlock(ctx, "order_id", orderId);
  if (qris) return { block: qris };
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
    return {
      block: {
        code: "invalid_state",
        message: "Pesanan ini sudah dibayar online, jadi tidak perlu dibayar atau diubah di kasir.",
        details: { reason: "online_payment_paid" },
      },
    };
  }
  const open = payments.find((p) => p.status === "pending");
  if (!open) return { block: null };
  const overdue =
    open.expires_at !== null &&
    ctx.now.getTime() >= new Date(open.expires_at).getTime() + EXPIRY_GRACE_MS &&
    open.provider_fraud_status !== "challenge";
  if (!overdue) {
    return {
      block: {
        code: "invalid_state",
        message: "Tamu sedang membayar pesanan ini secara online. Tunggu sampai pembayarannya selesai atau kedaluwarsa, lalu coba lagi.",
        details: { reason: "online_payment_open", expiresAt: open.expires_at },
      },
    };
  }
  return { block: null, overdueId: open.id };
}

/**
 * A QRIS the counter is showing for this order or table bill and the guest may still pay (#154): the
 * bill cannot take another payment or change until it is paid, cancelled or expired, because the
 * gateway may still take the guest's money for its amount.
 */
export async function refuseWhileCounterQrisOpen(ctx: CounterContext, column: "order_id" | "table_session_id", id: string) {
  const block = await counterQrisBlock(ctx, column, id);
  if (block) throw blockError(block);
}

/** What `refuseWhileCounterQrisOpen` decides, read only. */
export async function counterQrisBlock(ctx: Pick<CounterContext, "db">, column: "order_id" | "table_session_id", id: string): Promise<ChangeBlock | null> {
  const open = await ctx.db
    .selectFrom("payments")
    .select(["id", "expires_at"])
    .where(column, "=", id)
    .where("status", "=", "pending")
    .where("integration_id", "is not", null)
    .where("device_id", "is not", null)
    .executeTakeFirst();
  if (!open) return null;
  return {
    code: "invalid_state",
    message: "QRIS untuk tagihan ini masih menunggu dibayar. Cek status atau batalkan QRIS-nya dulu.",
    details: { reason: "counter_qris_open", paymentId: open.id, expiresAt: open.expires_at },
  };
}
