import "server-only";
import { notFound } from "next/navigation";
import { hasPermission } from "@/server/auth/policy";
import { requireMerchant } from "@/server/auth/session";
import { storeReach } from "@/server/stores/reach";

/**
 * Pengaturan > WhatsApp is for `wa_order.manage` (ADR-090, part d1); anyone else gets a 404, as for any page they may
 * not open. Every page and action calls this itself. `wholeMerchant` is false for staff limited to some stores: the
 * switches and the prefix reach every store, so they may open the page but not change anything.
 */
export async function requireWaOrderAccess(slug: string) {
  const context = await requireMerchant(slug);
  if (!hasPermission(context.access, "wa_order.manage")) notFound();
  const reach = await storeReach(context.access.merchantId, context.access.membershipId);
  return { ...context, wholeMerchant: reach === null, reach };
}

export async function requireWaOrderWrite(slug: string) {
  const context = await requireWaOrderAccess(slug);
  if (!context.wholeMerchant) notFound();
  return context;
}
