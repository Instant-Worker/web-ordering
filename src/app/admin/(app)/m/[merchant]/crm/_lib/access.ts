import "server-only";
import { notFound } from "next/navigation";
import { hasPermission } from "@/server/auth/policy";
import { requireMerchant } from "@/server/auth/session";
import type { StoreScope } from "@/server/crm/scope";
import { getDb } from "@/server/db/client";
import { accessibleStoreIds } from "@/server/stores/access";

/**
 * The signed-in staff member's access, for a CRM page. Every CRM page calls this itself: a layout
 * check alone does not guard a page, because a page's payload can be fetched without its layout.
 *
 * `storeScope` is null for staff who manage every store, or the ids of the stores a limited member
 * manages; CRM pages pass it to every query (ADR-019).
 */
export async function requireCrmAccess(slug: string) {
  const session = await requireMerchant(slug);
  if (!hasPermission(session.access, "crm.read")) notFound();
  const storeScope = await crmStoreScope(session.access.merchantId, session.access.membershipId);
  return { ...session, storeScope };
}

export async function crmStoreScope(merchantId: string, membershipId: string | null): Promise<StoreScope> {
  const stores = await accessibleStoreIds(getDb(), merchantId, membershipId);
  return stores ? [...stores] : null;
}
