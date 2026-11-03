import "server-only";
import { notFound } from "next/navigation";
import { hasPermission } from "@/server/auth/policy";
import { requireMerchant } from "@/server/auth/session";
import { getDb } from "@/server/db/client";
import { listReportStores, type ReportScope } from "@/server/reports/scope";
import { storeReach } from "@/server/stores/reach";

/**
 * The signed-in staff member's access to Studio's order list and sales report. `report.read`
 * ("Lihat laporan penjualan dan tutup hari") is the permission Counter's day report uses, so the
 * same people see sales in both. Every page and export calls this itself: a layout check does not
 * guard a page or a route handler. Rekonsiliasi asks `recon.read` instead (ADR-089).
 */
export async function requireReportAccess(slug: string, permission = "report.read") {
  const session = await requireMerchant(slug);
  if (!hasPermission(session.access, permission)) notFound();
  const db = getDb();
  const reach = await storeReach(session.access.merchantId, session.access.membershipId);
  const scope: ReportScope = { merchantId: session.access.merchantId, storeIds: reach ? [...reach] : null };
  const stores = await listReportStores(db, scope);
  return { ...session, db, scope, stores };
}
