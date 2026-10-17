import type { GuestPayment, ServiceMode, TenantConfig } from "@/types/ordering";

/**
 * Which checkout a guest sees (#162). Counter and open-bill orders, and online ones with the merchant's
 * gateway connected, go to the server. A real store paid online without a gateway gets "unavailable":
 * nothing is placed and the guest is told to order at the counter. The demo, which never places an order,
 * runs only for the bundled fixture menu (no store payment settings) outside production.
 */
export type CheckoutMode = { kind: "server"; payment: GuestPayment } | { kind: "unavailable" } | { kind: "demo" };

export function checkoutMode(
  tenant: Pick<TenantConfig, "guestPayment" | "onlinePayment">,
  serviceMode: ServiceMode | undefined,
  nodeEnv: string | undefined,
): CheckoutMode {
  const payment = serviceMode ? tenant.guestPayment?.[serviceMode] : undefined;
  if (payment === "counter" || payment === "bill" || (payment === "online" && tenant.onlinePayment)) return { kind: "server", payment };
  if (!tenant.guestPayment && nodeEnv !== "production") return { kind: "demo" };
  return { kind: "unavailable" };
}
