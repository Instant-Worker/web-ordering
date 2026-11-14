import { agentEnabled } from "@/server/agent/access";
import { personaPermission, personas, type PersonaId } from "@/server/agent/personas";
import { hasPermission } from "@/server/auth/policy";
import { getAgentQuotaStatus } from "@/server/agent/quota";
import { requireReportAccess } from "../../_reports/access";

/**
 * The monthly pool of each persona, so the panel can say what is left before a refusal has to (ADR-116). Read only; the
 * same for every member of the merchant, from the session's merchant.
 */
export const dynamic = "force-dynamic";

export async function GET(_request: Request, { params }: { params: Promise<{ merchant: string }> }) {
  const { merchant: slug } = await params;
  if (!(await agentEnabled(slug))) return new Response(null, { status: 404 });
  const { db, access } = await requireReportAccess(slug);
  if (!access.membershipId) return new Response(null, { status: 404 });
  const items = await Promise.all((Object.keys(personas) as PersonaId[]).filter((id) => hasPermission(access, personaPermission(id))).map(async (persona) => ({ persona, ...(await getAgentQuotaStatus(db, access.merchantId, persona)) })));
  return Response.json({ items }, { headers: { "cache-control": "no-store" } });
}
