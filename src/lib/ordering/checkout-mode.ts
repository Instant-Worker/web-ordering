import type { GuestPayment, ServiceMode, TenantConfig } from "@/types/ordering";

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
