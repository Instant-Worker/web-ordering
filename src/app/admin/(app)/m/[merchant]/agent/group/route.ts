import type { NextRequest } from "next/server";
import { agentEnabled } from "@/server/agent/access";
import { recentTurns, rememberTurn } from "@/server/agent/memory";
import { AgentUnavailable } from "@/server/agent/model";
import { hasPermission } from "@/server/auth/policy";
import { personaPermission, personas, type PersonaId } from "@/server/agent/personas";
import { runAgent, type AgentAnswer } from "@/server/agent/run";
import { chargeAgentQuestion, refundAgentQuestion } from "@/server/agent/quota";
import { ndjson } from "@/server/agent/stream";
import { consumeRate } from "@/server/limits";
import { requireReportAccess } from "../../_reports/access";

/**
 * One question to a group of personas (AGT-12). Each member answers with its own instructions, its own tools
 * and its own monthly pool, so a group is not a new agent: it is the same agents asked at once. The session
 * decides who asks and which members are allowed; the body carries only the member ids and the question.
 */
export const dynamic = "force-dynamic";
export const maxDuration = 60;

const MIN_MEMBERS = 2;
const MAX_MEMBERS = 4;

export async function POST(request: NextRequest, { params }: { params: Promise<{ merchant: string }> }) {
  const { merchant: slug } = await params;
  if (!(await agentEnabled(slug))) return new Response(null, { status: 404 });
  const { db, scope, access } = await requireReportAccess(slug);
  const membershipId = access.membershipId;
  if (!membershipId) return new Response(null, { status: 403 });
  const body = (await request.json().catch(() => null)) as { personas?: unknown; question?: unknown; stream?: unknown } | null;
  const question = typeof body?.question === "string" ? body.question.trim() : "";
  if (!question) return Response.json({ error: "Pertanyaan kosong." }, { status: 400 });
  const may = (id: PersonaId) => hasPermission(access, personaPermission(id));
  // "auto" is not a member: a group is a set of real agents, and the router would answer twice for one of them.
  const asked = Array.isArray(body?.personas) ? body.personas.filter((id): id is string => typeof id === "string") : [];
  const members = [...new Set(asked)].filter((id): id is PersonaId => id !== "auto" && id in personas && may(id as PersonaId));
  if (members.length < MIN_MEMBERS) return Response.json({ error: "Pilih minimal dua agen yang boleh Anda pakai." }, { status: 400 });
  if (members.length > MAX_MEMBERS) return Response.json({ error: `Satu grup paling banyak ${MAX_MEMBERS} agen.` }, { status: 400 });
  const wantsStream = body?.stream === true;

  // Every member spends one unit of its own pool; a member with nothing left is left out, not charged.
  const charged: { persona: PersonaId; period: string }[] = [];
  for (const persona of members) {
    const period = await chargeAgentQuestion(db, access.merchantId, persona);
    if (period) charged.push({ persona, period });
  }
  const give = () => Promise.all(charged.map((c) => refundAgentQuestion(db, access.merchantId, c.persona, c.period).catch(() => undefined)));
  if (charged.length < MIN_MEMBERS) {
    await give();
    return Response.json({ error: "Kuota pertanyaan bulan ini sudah habis untuk agen di grup ini." }, { status: 429 });
  }
  const running = charged.map((c) => c.persona);

  try {
    if (!(await consumeRate(db, "agent_merchant", access.merchantId))) {
      await give();
      return Response.json({ error: "Batas pertanyaan hari ini sudah habis." }, { status: 429 });
    }
    const ask = async (): Promise<AgentAnswer[]> => {
      const context = { merchantId: access.merchantId, merchantSlug: slug, storeIds: scope.storeIds ? [...scope.storeIds] : null, membershipId };
      // Members answer side by side: a group that waited for each in turn would take as long as the sum.
      const answers = await Promise.all(
        running.map(async (persona) => {
          const history = await recentTurns(db, access.merchantId, membershipId, persona).catch(() => []);
          const answer = await runAgent({ persona, question, history, context });
          await rememberTurn(db, { merchantId: access.merchantId, membershipId, persona, question: question.slice(0, 1000), answer: answer.remember }).catch(() => undefined);
          return answer;
        }),
      );
      return answers;
    };
    if (wantsStream) {
      return ndjson(ask, async () => {
        await give();
        return { type: "error", error: "Asisten belum bisa menjawab. Coba lagi sebentar lagi." };
      }, undefined, running);
    }
    const answers = await ask();
    return Response.json({ answers: answers.map((a) => ({ persona: a.persona, text: a.text, tables: a.tables, usage: a.usage })) }, { headers: { "cache-control": "no-store" } });
  } catch (error) {
    await give();
    if (error instanceof AgentUnavailable) return Response.json({ error: "Asisten belum dinyalakan." }, { status: 503 });
    throw error;
  }
}
