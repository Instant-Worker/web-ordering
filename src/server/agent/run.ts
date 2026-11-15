import "server-only";
import { Agent } from "@mastra/core/agent";
import { agentRequestContext, type AgentContext } from "./context";
import { agentModel } from "./model";
import { personas, type PersonaId } from "./personas";
import type { ReportTable } from "./report-table";
import { factsFromTables, narration, scrubSlots, SlotError } from "./slots";

export interface AgentAnswer {
  persona: PersonaId;
  /** The model's words with the slots filled, or a plain line when the model kept typing numbers. */
  text: string;
  tables: ReportTable[];
  usage: { inputTokens: number; outputTokens: number };
  /** What memory may keep of the answer: the model's words with every figure replaced by "[angka]". Empty when the words were dropped. */
  remember: string;
}

export const FALLBACK_TEXT = "Berikut tabelnya.";
const MAX_QUESTION = 1000;

type Message = { role: "user"; content: string } | { role: "assistant"; content: string };
type Ask = (messages: Message[]) => Promise<{ text: string; usage: { inputTokens?: number; outputTokens?: number } }>;

/**
 * Asks the persona one question. The tools read the merchant from the context built here, the tables they
 * make are kept by the run, and the answer is shown only with its slots filled: a digit the model typed
 * itself gets one correction, then the text is dropped and the tables speak.
 */
export async function runAgent(input: { persona: PersonaId; question: string; context: AgentContext; history?: Message[]; ask?: Ask }): Promise<AgentAnswer> {
  const question = input.question.trim().slice(0, MAX_QUESTION);
  const persona = personas[input.persona];
  const requestContext = agentRequestContext(input.context);
  const tables: ReportTable[] = [];
  requestContext.set("tables", tables);
  const ask: Ask =
    input.ask ??
    (async (messages) => {
      // `as never`: the provider package and Mastra each carry their own copy of the model interface type; the shape is the same.
      const agent = new Agent({ id: persona.id, name: persona.name, instructions: persona.instructions, model: agentModel() as never, tools: persona.tools });
      const result = await agent.generate(messages, { requestContext, maxSteps: 5 });
      return { text: result.text, usage: result.usage };
    });
  const usage = { inputTokens: 0, outputTokens: 0 };
  const add = (u: { inputTokens?: number; outputTokens?: number }) => {
    usage.inputTokens += u.inputTokens ?? 0;
    usage.outputTokens += u.outputTokens ?? 0;
  };
  const messages: Message[] = [...(input.history ?? []), { role: "user", content: question }];
  for (let attempt = 0; attempt < 2; attempt++) {
    const reply = await ask(messages);
    add(reply.usage);
    try {
      return { persona: persona.id, text: narration(reply.text, factsFromTables(tables)), tables, usage, remember: scrubSlots(reply.text) };
    } catch (error) {
      if (!(error instanceof SlotError)) throw error;
      messages.push({ role: "assistant", content: reply.text }, { role: "user", content: `Tulis ulang tanpa angka di luar slot, pakai hanya slot yang ada di tabelmu, dan tanpa klaim tentang kebiasaan pelanggan atau pasar yang tidak ada di tabel. ${error.message}.` });
    }
  }
  return { persona: persona.id, text: FALLBACK_TEXT, tables, usage, remember: "" };
}
