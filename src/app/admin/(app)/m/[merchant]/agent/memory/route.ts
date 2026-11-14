import { agentEnabled } from "@/server/agent/access";
import { personaPermission, personas, type PersonaId } from "@/server/agent/personas";
import { hasPermission } from "@/server/auth/policy";
import { forgetAll, listRemembered } from "@/server/agent/memory";
import { requireReportAccess } from "../../_reports/access";

/**
 * What the agents remember of the signed-in member (ADR-116): GET lists the latest questions, DELETE forgets everything
 * ("Lupakan percakapan"). Only the member's own rows, in their own merchant, from the session.
 */
export const dynamic = "force-dynamic";

async function member(slug: string) {
  if (!(await agentEnabled(slug))) return null;
  const { db, access } = await requireReportAccess(slug);
  return access.membershipId ? { db, merchantId: access.merchantId, membershipId: access.membershipId, may: (persona: string) => persona in personas && hasPermission(access, personaPermission(persona as PersonaId)) } : null;
}

export async function GET(_request: Request, { params }: { params: Promise<{ merchant: string }> }) {
  const who = await member((await params).merchant);
  if (!who) return new Response(null, { status: 404 });
  // A member whose CRM right was taken away no longer reads their old CRM questions.
  const items = (await listRemembered(who.db, who.merchantId, who.membershipId)).filter((i) => who.may(i.persona));
  return Response.json({ items }, { headers: { "cache-control": "no-store" } });
}

export async function DELETE(_request: Request, { params }: { params: Promise<{ merchant: string }> }) {
  const who = await member((await params).merchant);
  if (!who) return new Response(null, { status: 404 });
  const removed = await forgetAll(who.db, who.merchantId, who.membershipId);
  return Response.json({ removed }, { headers: { "cache-control": "no-store" } });
}
