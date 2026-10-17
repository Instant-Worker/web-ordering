import "server-only";
import { notFound } from "next/navigation";
import { hasPermission } from "@/server/auth/policy";
import { requireMerchant } from "@/server/auth/session";
import { storeReach } from "@/server/stores/reach";

/**
 * Who may open and change the daily summary (ADR-054): `report.read` across every store. The summary
 * covers all stores, so staff limited to some stores see why they cannot change it. Every page and
 * action calls this itself.
 */
export async function requireSummaryAccess(slug: string) {
  const context = await requireMerchant(slug);
  if (!hasPermission(context.access, "report.read")) notFound();
  const reach = await storeReach(context.access.merchantId, context.access.membershipId);
  return { ...context, canManage: reach === null };
}
