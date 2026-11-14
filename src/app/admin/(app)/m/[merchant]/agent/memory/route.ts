import { agentEnabled } from "@/server/agent/access";
import { forgetAll, listRemembered } from "@/server/agent/memory";
import { requireReportAccess } from "../../_reports/access";

/**
 * What the agents remember of the signed-in member (ADR-116): GET lists the latest questions, DELETE forgets everything
 * ("Lupakan percakapan"). Only the member's own rows, in their own merchant, from the session.
 */
export const dynamic = "force-dynamic";

async function member(slug: string) {
  if (!agentEnabled(slug)) return null;
  const { db, access } = await requireReportAccess(slug);
  return access.membershipId ? { db, merchantId: access.merchantId, membershipId: access.membershipId } : null;
}

export async function GET(_request: Request, { params }: { params: Promise<{ merchant: string }> }) {
  const who = await member((await params).merchant);
  if (!who) return new Response(null, { status: 404 });
  const items = await listRemembered(who.db, who.merchantId, who.membershipId);
  return Response.json({ items }, { headers: { "cache-control": "no-store" } });
}

export async function DELETE(_request: Request, { params }: { params: Promise<{ merchant: string }> }) {
  const who = await member((await params).merchant);
  if (!who) return new Response(null, { status: 404 });
  const removed = await forgetAll(who.db, who.merchantId, who.membershipId);
  return Response.json({ removed }, { headers: { "cache-control": "no-store" } });
}
