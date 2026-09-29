import type { CounterContext } from "./context";
import { CounterError } from "./errors";

/**
 * A guest paying the order online (an open gateway payment) may still be charged, so the counter
 * cannot take the money too (the guest would pay twice), nor change the order (the gateway would take
 * the old total, and the payment could no longer be matched). The cashier waits until the online
 * payment is paid or has expired (ADR-034). `id` is an order, or a table bill with all its orders.
 */
export async function refuseWhilePayingOnline(ctx: CounterContext, column: "order_id" | "table_session_id", id: string) {
  const open = await ctx.db
    .selectFrom("payments as p")
    .innerJoin("orders as o", "o.id", "p.order_id")
    .select(["p.id", "p.expires_at"])
    .where(column === "order_id" ? "o.id" : "o.table_session_id", "=", id)
    .where("o.merchant_id", "=", ctx.device.merchantId)
    .where("p.status", "=", "pending")
    .where("p.integration_id", "is not", null)
    .executeTakeFirst();
  if (open) {
    throw new CounterError(
      "invalid_state",
      "Tamu sedang membayar pesanan ini secara online. Tunggu sampai pembayarannya selesai atau kedaluwarsa, lalu coba lagi.",
      { reason: "online_payment_open", expiresAt: open.expires_at },
    );
  }
}
