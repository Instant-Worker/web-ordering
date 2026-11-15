import { notFound } from "next/navigation";
import { AgentGallery } from "@/components/admin/agent/AgentGallery";
import type { CardId } from "@/lib/agent/persona-cards";
import { agentEnabled } from "@/server/agent/access";
import { personaPermission, personas, type PersonaId } from "@/server/agent/personas";
import { hasPermission } from "@/server/auth/policy";
import { requireMerchant } from "@/server/auth/session";

export const metadata = { title: "Agen · Servana Studio" };
export const dynamic = "force-dynamic";

/** The Agen page (AGT-11): the agents this login may ask. Off, the page is a 404 (the explanation for an admin or merchant switch arrives with the switches). */
export default async function AgentPage({ params }: { params: Promise<{ merchant: string }> }) {
  const { merchant: slug } = await params;
  const { access } = await requireMerchant(slug);
  if (!access.membershipId || !hasPermission(access, "report.read")) notFound();
  if (!(await agentEnabled(slug))) notFound();
  const allowed = (Object.keys(personas) as PersonaId[]).filter((id) => hasPermission(access, personaPermission(id))) as CardId[];
  return <AgentGallery slug={slug} allowed={allowed} />;
}
