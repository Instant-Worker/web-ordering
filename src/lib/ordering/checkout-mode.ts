import { formatIdr } from "@/lib/ordering/cart";
import type { OrderingCopy } from "@/lib/ordering/copy";
import type { GuestPayment, OrderQuote, ServiceMode, TenantConfig } from "@/types/ordering";

/**
 * Which checkout a guest sees (#162, ADR-034). Counter and open-bill orders, and online ones with the
 * merchant's gateway connected, go to the server. A channel paid online first without a gateway is paid
 * at the counter for now: the server already sends `counter` for it, and a page loaded before the gateway
 * went off is treated the same, so the guest only ever sees "Bayar di kasir". The demo, which never places
 * an order, runs only for the bundled fixture menu (no store payment settings) outside production; that
 * menu in production cannot take orders ("unavailable").
 */
export type CheckoutMode = { kind: "server"; payment: GuestPayment } | { kind: "unavailable" } | { kind: "demo" };

export function checkoutMode(
  tenant: Pick<TenantConfig, "guestPayment" | "onlinePayment">,
  serviceMode: ServiceMode | undefined,
  nodeEnv: string | undefined,
): CheckoutMode {
  const payment = serviceMode ? tenant.guestPayment?.[serviceMode] : undefined;
  if (payment === "online") return { kind: "server", payment: tenant.onlinePayment ? "online" : "counter" };
  if (payment === "counter" || payment === "bill") return { kind: "server", payment };
  if (!tenant.guestPayment && nodeEnv !== "production") return { kind: "demo" };
  return { kind: "unavailable" };
}

/**
 * What checkout asks the guest to pay: nothing once the server priced the order at Rp0 (`nothingDue`,
 * #534), so no channel picker and no Midtrans page, which would refuse an Rp0 payment anyway (#547).
 * Before the first quote, the channel's own payment.
 */
export function paymentAsked(payment: GuestPayment, quote: Pick<OrderQuote, "nothingDue"> | null): GuestPayment | "none" {
  return quote?.nothingDue ? "none" : payment;
}

/**
 * The final checkout button (#367): "Bayar Rp X" where the guest pays online, written like every other
 * rupiah amount on the page, and "Kirim pesanan" where they pay at the counter or on the table's bill.
 * A changed total is shown beside the button and in the notice above it, so the label stays the same.
 */
export function checkoutButtonText(
  copy: Pick<OrderingCopy, "payWithTotal" | "sendOrder" | "openingPayment" | "sendingOrder">,
  state: { online: boolean; sending: boolean; grandTotal: number | null },
): string {
  if (state.sending) return state.online ? copy.openingPayment : copy.sendingOrder;
  if (!state.online) return copy.sendOrder;
  return copy.payWithTotal(state.grandTotal === null ? "…" : formatIdr(state.grandTotal));
}
