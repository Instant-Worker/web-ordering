import "server-only";
import { notFound } from "next/navigation";
import { requireMerchant } from "@/server/auth/session";
import { getDb } from "@/server/db/client";
import { mayUseSummary, summaryActor } from "@/server/owner-summary/access";
import { storeReach } from "@/server/stores/reach";

/**
 * The daily summary page and its actions are for `report.read` across every store (ADR-054); anyone
 * else gets a 404, as for any page they may not open. Every page and action calls this itself. The
 * `actor` says what this person may change (#247); settings.ts checks it again in each write.
 */
export async function requireSummaryAccess(slug: string) {
  const context = await requireMerchant(slug);
  const reach = await storeReach(context.access.merchantId, context.access.membershipId);
  if (!(await mayUseSummary(getDb(), context.access, reach))) notFound();
  return { ...context, actor: await summaryActor(getDb(), context.access) };
}
