import type { NextRequest } from "next/server";
import { agentEnabled } from "@/server/agent/access";
import { recentTurns, rememberTurn } from "@/server/agent/memory";
import { AgentUnavailable } from "@/server/agent/model";
import { hasPermission } from "@/server/auth/policy";
import { routePersona } from "@/server/agent/router";
import { personaPermission, personas, type PersonaId } from "@/server/agent/personas";
import { runAgent } from "@/server/agent/run";
import { chargeAgentQuestion, refundAgentQuestion } from "@/server/agent/quota";
import { ndjson } from "@/server/agent/stream";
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
  if (!(await agentEnabled(slug))) return new Response(null, { status: 404 });
  const { db, scope, access } = await requireReportAccess(slug);
  // The agent is for the merchant's own staff: no membership, no agent.
  const membershipId = access.membershipId;
  if (!membershipId) return new Response(null, { status: 403 });
  const body = (await request.json().catch(() => null)) as { persona?: unknown; question?: unknown; stream?: unknown } | null;
  const question = typeof body?.question === "string" ? body.question.trim() : "";
  if (!question) return Response.json({ error: "Pertanyaan kosong." }, { status: 400 });
  const may = (id: PersonaId) => hasPermission(access, personaPermission(id));
  // "auto" is the router: it picks a persona the member may ask, and everything after (permission, quota, memory) is that persona's.
  const persona = body?.persona === "auto" ? routePersona(question, may) : typeof body?.persona === "string" && body.persona in personas ? (body.persona as PersonaId) : "keuangan";
  // A persona may need more than the reports: CRM figures also need `crm.read` (checked before anything is charged).
  if (!may(persona)) return Response.json({ error: "Akun ini belum boleh memakai asisten ini." }, { status: 403 });
  const wantsStream = body?.stream === true;
  // The monthly pool first: a merchant with nothing left must not also burn a unit of its daily cap on every refusal.
  const period = await chargeAgentQuestion(db, access.merchantId, persona);
  if (!period) return Response.json({ error: "Kuota pertanyaan bulan ini sudah habis." }, { status: 429 });
  const give = () => refundAgentQuestion(db, access.merchantId, persona, period).catch(() => undefined);
  try {
    if (!(await consumeRate(db, "agent_merchant", access.merchantId))) {
      await give();
      return Response.json({ error: "Batas pertanyaan hari ini sudah habis." }, { status: 429 });
    }
    const ask = async () => {
      // Memory completes an answer; failing to read it must not cost the answer.
      const history = await recentTurns(db, access.merchantId, membershipId, persona).catch(() => []);
      const answer = await runAgent({ persona, question, history, context: { merchantId: access.merchantId, merchantSlug: slug, storeIds: scope.storeIds ? [...scope.storeIds] : null, membershipId } });
      // Remembering is a courtesy: a failure here must not lose an answer that was made.
      await rememberTurn(db, { merchantId: access.merchantId, membershipId, persona, question: question.slice(0, 1000), answer: answer.remember }).catch(() => undefined);
      return answer;
    };
    if (wantsStream) {
      // The failure of the model is told inside the stream, since the status line has gone by then.
      return ndjson(ask, async () => {
        await give();
        return { type: "error", error: "Asisten belum bisa menjawab. Coba lagi sebentar lagi." };
      }, undefined, persona);
    }
    // What memory keeps of the answer stays on the server.
    const answer = await ask();
    return Response.json({ persona: answer.persona, text: answer.text, tables: answer.tables, usage: answer.usage }, { headers: { "cache-control": "no-store" } });
  } catch (error) {
    // The model never answered, or a check failed before it: the question is not counted.
    await give();
    if (error instanceof AgentUnavailable) return Response.json({ error: "Asisten belum dinyalakan." }, { status: 503 });
    throw error;
  }
}
