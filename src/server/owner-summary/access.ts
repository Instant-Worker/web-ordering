import "server-only";
import type { Kysely } from "kysely";
import { hasPermission } from "@/server/auth/policy";
import type { DB } from "@/server/db/types";
import { accessibleStoreIds } from "@/server/stores/access";

/**
 * Who may open and change the daily summary (ADR-054): `report.read` across every store. The summary
 * covers all stores and has no store-scoped version, so staff limited to some stores do not get the
 * page at all: its preview, recipients and outbox are merchant-wide.
 */
export function summaryAllowed(
  access: { isPlatformAdmin?: boolean; permissions: ReadonlySet<string> },
  reach: Set<string> | null,
): boolean {
  return hasPermission(access, "report.read") && reach === null;
}

export async function mayUseSummary(
  db: Kysely<DB>,
  access: { merchantId: string; membershipId: string | null; isPlatformAdmin?: boolean; permissions: ReadonlySet<string> },
  reach?: Set<string> | null,
): Promise<boolean> {
  if (!hasPermission(access, "report.read")) return false;
  return summaryAllowed(access, reach !== undefined ? reach : await accessibleStoreIds(db, access.merchantId, access.membershipId));
}
