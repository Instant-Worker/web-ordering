import type { AgentAnswer } from "./run";
import type { ReportTable } from "./report-table";

/*
 * The answer of a run as a stream of events (AGT-00). The text is checked whole before any of it leaves, so a
 * sentence the viewer reads has already passed the number check; the stream then hands it over sentence by
 * sentence, tables first, so the panel can show them while the words arrive. It is not token streaming:
 * a token cannot be shown before the check that the sentence has no number of the model's own.
 */

export type AgentEvent =
  | { type: "status"; state: "thinking"; persona?: string }
  | { type: "table"; table: ReportTable; persona?: string }
  | { type: "text"; text: string; persona?: string }
  | { type: "done"; persona: string; usage: AgentAnswer["usage"] }
  | { type: "error"; error: string };

/**
 * Splits at a sentence end: a mark followed by whitespace, so the dots inside a filled figure ("Rp12.500.000") never cut it.
 * The whitespace between sentences is dropped; a consumer joins the `text` events with a space.
 */
export function sentences(text: string): string[] {
  // Text the model wrote before and after a tool call arrives glued ("dulu.Periode"): a mark after a lowercase letter and before a capital also ends a sentence.
  return text.split(/(?<=[.!?])\s+|(?<=[a-z][.!?])(?=[A-Z])/).map((s) => s.trim()).filter(Boolean);
}

export function answerEvents(answer: AgentAnswer): AgentEvent[] {
  return [
    ...answer.tables.map((table): AgentEvent => ({ type: "table", table, persona: answer.persona })),
    ...sentences(answer.text).map((text): AgentEvent => ({ type: "text", text, persona: answer.persona })),
    { type: "done", persona: answer.persona, usage: answer.usage },
  ];
}

/**
 * One JSON object per line; `pause` spaces the sentences so the viewer can follow them. `work` may answer for
 * several personas at once (a group): every event then carries the persona it belongs to, and `persona` names
 * each of them up front so the panel can show who is thinking before the first answer lands.
 */
export function ndjson(
  work: () => Promise<AgentAnswer | AgentAnswer[]>,
  onFail: () => Promise<AgentEvent>,
  pause = 40,
  persona?: string | readonly string[],
): Response {
  const encoder = new TextEncoder();
  const line = (event: AgentEvent) => encoder.encode(`${JSON.stringify(event)}\n`);
  let gone = false;
  const body = new ReadableStream<Uint8Array>({
    async start(controller) {
      const send = (event: AgentEvent) => {
        if (gone) return;
        try {
          controller.enqueue(line(event));
        } catch {
          gone = true;
        }
      };
      // The persona is told first, so a question sent to "Otomatis" shows who is answering before the answer comes.
      for (const who of typeof persona === "string" ? [persona] : (persona ?? [])) send({ type: "status", state: "thinking", persona: who });
      let answers: AgentAnswer[];
      try {
        const result = await work();
        answers = Array.isArray(result) ? result : [result];
      } catch {
        // Only a model that did not answer is a failure to give the unit back for (`onFail`); a viewer who left is not.
        send(await onFail());
        if (!gone) controller.close();
        return;
      }
      for (const answer of answers) {
        for (const event of answerEvents(answer)) {
          send(event);
          if (gone) break;
          if (event.type === "text" && pause > 0) await new Promise((r) => setTimeout(r, pause));
        }
        if (gone) break;
      }
      if (!gone) controller.close();
    },
    cancel() {
      gone = true;
    },
  });
  return new Response(body, { headers: { "content-type": "application/x-ndjson; charset=utf-8", "cache-control": "no-store", "x-accel-buffering": "no" } });
}
