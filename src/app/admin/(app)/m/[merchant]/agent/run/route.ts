import type { NextRequest } from "next/server";
import { agentEnabled } from "@/server/agent/access";
import { AgentUnavailable } from "@/server/agent/model";
import { personas, type PersonaId } from "@/server/agent/personas";
import { runAgent } from "@/server/agent/run";
import { chargeAgentQuestion, refundAgentQuestion } from "@/server/agent/quota";
import { consumeRate } from "@/server/limits";
import { requireReportAccess } from "../../_reports/access";

/**
 * One question to a persona (AGT-00). The session decides who asks: the merchant, the stores and the right to
 * read reports come from it and never from the body, which carries only the persona and the question.
 */
export const dynamic = "force-dynamic";
export const maxDuration = 60;

export async function POST(request: NextRequest, { params }: { params: Promise<{ merchant: string }> }) {
  const { merchant: slug } = await params;
  // The switch first: a merchant without the agent costs no query.
  if (!agentEnabled(slug)) return new Response(null, { status: 404 });
  const { db, scope, access } = await requireReportAccess(slug);
  // The agent is for the merchant's own staff: no membership, no agent.
  if (!access.membershipId) return new Response(null, { status: 403 });
  const body = (await request.json().catch(() => null)) as { persona?: unknown; question?: unknown } | null;
  const persona = typeof body?.persona === "string" && body.persona in personas ? (body.persona as PersonaId) : "keuangan";
  const question = typeof body?.question === "string" ? body.question.trim() : "";
  if (!question) return Response.json({ error: "Pertanyaan kosong." }, { status: 400 });
  // The monthly pool first: a merchant with nothing left must not also burn a unit of its daily cap on every refusal.
  const period = await chargeAgentQuestion(db, access.merchantId, persona);
  if (!period) return Response.json({ error: "Kuota pertanyaan bulan ini sudah habis." }, { status: 429 });
  if (!(await consumeRate(db, "agent_merchant", access.merchantId))) {
    await refundAgentQuestion(db, access.merchantId, persona, period).catch(() => undefined);
    return Response.json({ error: "Batas pertanyaan hari ini sudah habis." }, { status: 429 });
  }
  try {
    const answer = await runAgent({ persona, question, context: { merchantId: access.merchantId, merchantSlug: slug, storeIds: scope.storeIds ? [...scope.storeIds] : null, membershipId: access.membershipId } });
    return Response.json(answer, { headers: { "cache-control": "no-store" } });
  } catch (error) {
    // The model never answered: the question is not counted.
    await refundAgentQuestion(db, access.merchantId, persona, period).catch(() => undefined);
    if (error instanceof AgentUnavailable) return Response.json({ error: "Asisten belum dinyalakan." }, { status: 503 });
    throw error;
  }
}
