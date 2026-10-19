import "server-only";
import type { Kysely } from "kysely";
import { isOwner } from "@/server/anomaly/shifts";
import { hasPermission } from "@/server/auth/policy";
import type { DB } from "@/server/db/types";
import { accessibleStoreIds } from "@/server/stores/access";
import type { SummaryActor } from "./settings";

/**
 * Who may open the daily summary (ADR-054): `report.read` across every store. The summary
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

/**
 * What the person on the page may change (#247): the owner or a role with `staff.manage` changes the
 * setting and every number but another owner's; anyone else who may open the page only their own number.
 */
export async function summaryActor(
  db: Kysely<DB>,
  access: { merchantId: string; membershipId: string | null; isPlatformAdmin?: boolean; permissions: ReadonlySet<string> },
): Promise<SummaryActor> {
  const canManageAll = hasPermission(access, "staff.manage") || (access.membershipId !== null && (await isOwner(db, access.merchantId, access.membershipId)));
  return { membershipId: access.membershipId, canManageAll };
}
