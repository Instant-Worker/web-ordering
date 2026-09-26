import "server-only";
import { notFound } from "next/navigation";
import { hasPermission } from "@/server/auth/policy";
import { requireMerchant } from "@/server/auth/session";

/**
 * The signed-in staff member's access, for a CRM page. Every CRM page calls this itself: a layout
 * check alone does not guard a page, because a page's payload can be fetched without its layout.
 */
export async function requireCrmAccess(slug: string) {
  const session = await requireMerchant(slug);
  if (!hasPermission(session.access, "crm.read")) notFound();
  return session;
}
