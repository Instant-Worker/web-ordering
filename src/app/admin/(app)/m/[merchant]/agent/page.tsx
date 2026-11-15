import { notFound } from "next/navigation";
import { AgentGallery } from "@/components/admin/agent/AgentGallery";
import type { CardId } from "@/lib/agent/persona-cards";
import { agentState } from "@/server/agent/access";
import { personaPermission, personas, type PersonaId } from "@/server/agent/personas";
import { hasPermission } from "@/server/auth/policy";
import { requireMerchant } from "@/server/auth/session";

export const metadata = { title: "Agen · Servana Studio" };
export const dynamic = "force-dynamic";

/** The Agen page (AGT-11): the agents this login may ask. Without the plan the page is a 404; switched off by Servana or by the store, it says so, so a bookmark does not end in a bare 404. */
export default async function AgentPage({ params }: { params: Promise<{ merchant: string }> }) {
  const { merchant: slug } = await params;
  const { access } = await requireMerchant(slug);
  if (!access.membershipId || !hasPermission(access, "report.read")) notFound();
  const state = await agentState(slug);
  if (!state.enabled && state.reason === "not_in_plan") notFound();
  const off = state.enabled ? undefined : state.reason === "admin_off" ? "Asisten dimatikan oleh Servana untuk toko ini. Hubungi Servana untuk menyalakannya." : "Asisten dimatikan di Pengaturan toko. Nyalakan lagi dari Pengaturan.";
  const allowed = (Object.keys(personas) as PersonaId[]).filter((id) => hasPermission(access, personaPermission(id))) as CardId[];
  return <AgentGallery slug={slug} allowed={allowed} off={off} />;
}
