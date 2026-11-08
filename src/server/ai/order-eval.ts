import type { Catalog } from "@/server/counter/catalog";
import type { Interpretation, ModelUsage } from "@/server/robot/reading";

/*
 * The output side of `scripts/wa-order-eval.mts`: one JSON line per guest sentence read by the model reader, and
 * the closing summary. No secret and no env value passes through here; a failed call is reduced to a short,
 * redacted message.
 */

export interface EvalRecord {
  sentence: string;
  /** `order`, `add_to_order`, `remove_from_order`, a guest intent, `unclear`, or `failed` (the call threw). */
  intent: string;
  language: string | null;
  lines: { dish: string; qty: number; options: { name: string; qty: number }[]; note: string | null }[];
  /** What the guest asked for that was not placed (ADR-106); the guest is asked about each by name. */
  unmatched?: string[];
  /** For `remove_from_order`: the menu names the guest wants taken out. */
  removed?: string[];
  status: "ok" | "unclear" | "failed";
  error?: string;
  latencyMs: number;
  usage: ModelUsage | null;
}

/** One read: the interpretation, and the language the model reported (null when it did not get that far). */
export type EvalRead = (sentence: string) => Promise<{ reading: Interpretation; language: string | null }>;

/** The sentences of a file: a JSON array of strings, or one per line (blank lines skipped). */
export function parseSentences(raw: string): string[] {
  const text = raw.trim();
  if (text.startsWith("[")) {
    const parsed: unknown = JSON.parse(text);
    if (!Array.isArray(parsed) || parsed.some((item) => typeof item !== "string")) throw new Error("The JSON file must be an array of strings.");
    return parsed.map((item) => item.trim()).filter(Boolean);
  }
  return text.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
}

/** A galat reduced to a short line with every known secret value and anything key- or URL-shaped removed. */
export function redactError(error: unknown, secrets: (string | undefined)[]): string {
  let message = error instanceof Error ? `${error.name}: ${error.message}` : "unknown error";
  for (const secret of secrets) if (secret) message = message.split(secret).join("[redacted]");
  return message.replace(/https?:\/\/\S+/g, "[url]").replace(/\b(sk|key|pk)-[\w-]{8,}/gi, "[redacted]").slice(0, 200);
}

export async function evaluateSentence(sentence: string, read: EvalRead, catalog: Catalog, secrets: (string | undefined)[], clock: () => number = Date.now): Promise<EvalRecord> {
  const started = clock();
  try {
    const { reading, language } = await read(sentence);
    const base = { sentence, language, latencyMs: clock() - started, usage: reading.usage ?? null };
    if (reading.kind === "unclear") return { ...base, intent: "unclear", lines: [], ...(reading.unmatched?.length ? { unmatched: reading.unmatched } : {}), status: "unclear" };
    if (reading.kind === "intent") return { ...base, intent: reading.intent, lines: [], status: "ok" };
    const name = (dishId: string) => catalog.dishes.get(dishId)?.name ?? dishId;
    if (reading.kind === "remove") return { ...base, intent: "remove_from_order", lines: [], removed: reading.dishIds.map(name), ...(reading.unmatched?.length ? { unmatched: reading.unmatched } : {}), status: "ok" };
    const lines = reading.lines.map((line) => ({
      dish: name(line.dishId),
      qty: line.qty,
      options: line.options.map((choice) => ({ name: name(catalog.options.get(choice.optionId)?.childDishId ?? choice.optionId), qty: choice.qty })),
      note: line.note ?? null,
    }));
    return { ...base, intent: reading.mode === "add" ? "add_to_order" : "order", lines, ...(reading.unmatched?.length ? { unmatched: reading.unmatched } : {}), status: "ok" };
  } catch (error) {
    return { sentence, intent: "failed", language: null, lines: [], status: "failed", error: redactError(error, secrets), latencyMs: clock() - started, usage: null };
  }
}

export function summarize(records: EvalRecord[]) {
  const times = records.map((record) => record.latencyMs).sort((a, b) => a - b);
  const p95 = times.length ? times[Math.min(times.length - 1, Math.ceil(times.length * 0.95) - 1)] : 0;
  return {
    summary: true as const,
    count: records.length,
    ok: records.filter((record) => record.status === "ok").length,
    unclear: records.filter((record) => record.status === "unclear").length,
    failed: records.filter((record) => record.status === "failed").length,
    avgLatencyMs: times.length ? Math.round(times.reduce((sum, ms) => sum + ms, 0) / times.length) : 0,
    p95LatencyMs: p95,
    tokens: {
      input: records.reduce((sum, record) => sum + (record.usage?.input ?? 0), 0),
      output: records.reduce((sum, record) => sum + (record.usage?.output ?? 0), 0),
    },
  };
}
