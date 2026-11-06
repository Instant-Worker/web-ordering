// Reads a list of guest sentences with the model reader of the WhatsApp order chat (AI_ORDER_MODEL) against one
// branch's real menu, and prints one JSON line per sentence plus a summary. It sends no WhatsApp message, writes no
// order and does not touch the AI quota: it calls the model layer directly. Run it in the server container:
//
//   npx tsx scripts/wa-order-eval.mts --store <store code> --merchant <merchant slug> --in kalimat.txt
//
// --in is one sentence per line, or a JSON array of strings. Needs DATABASE_URL, ANTHROPIC_API_KEY, AI_ORDER_MODEL and,
// when used, AI_ANTHROPIC_BASE_URL. The first line is `model_configured` (a boolean); no key, base URL or env value is printed.
import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { Kysely, PostgresDialect } from "kysely";
import { Pool } from "pg";

// "server-only" throws outside a Next.js build; tsx loads the server modules as CommonJS, so point it at the empty stub the jobs build uses.
const cjs = createRequire(import.meta.url);
const Module = cjs("node:module") as { _resolveFilename: (request: string, ...rest: unknown[]) => string };
const stub = fileURLToPath(new URL("./server-only-stub.mjs", import.meta.url));
const resolveFilename = Module._resolveFilename;
Module._resolveFilename = (request, ...rest) => resolveFilename(request === "server-only" ? stub : request, ...rest);

const { createModelInterpreter, getOrderModel } = await import("../src/server/ai/order-agent.ts");
const { evaluateSentence, parseSentences, redactError, summarize } = await import("../src/server/ai/order-eval.ts");
const { loadCatalog } = await import("../src/server/counter/catalog.ts");
type DB = import("../src/server/db/types.ts").DB;

const { values } = parseArgs({ options: { merchant: { type: "string" }, store: { type: "string" }, in: { type: "string" } } });
const secrets = [process.env.ANTHROPIC_API_KEY, process.env.AI_ANTHROPIC_BASE_URL, process.env.DATABASE_URL];
const print = (row: unknown) => console.log(JSON.stringify(row));

const configured = getOrderModel(process.env);
print({ model_configured: configured !== null });
if (!configured) process.exit(1);
if (!values.merchant || !values.store || !values.in || !process.env.DATABASE_URL) {
  console.error("Required: --merchant <slug> --store <store code> --in <file>, and DATABASE_URL.");
  process.exit(1);
}

const db = new Kysely<DB>({ dialect: new PostgresDialect({ pool: new Pool({ connectionString: process.env.DATABASE_URL }) }) });
try {
  const store = await db
    .selectFrom("stores as s")
    .innerJoin("merchants as m", "m.id", "s.merchant_id")
    .select(["s.id as storeId", "m.id as merchantId"])
    .where("m.slug", "=", values.merchant)
    .where("s.code", "=", values.store)
    .where("s.deleted_at", "is", null)
    .executeTakeFirst();
  if (!store) throw new Error(`No store "${values.store}" for merchant "${values.merchant}".`);
  const catalog = await loadCatalog(db, store.merchantId, store.storeId);
  const sentences = parseSentences(await readFile(values.in, "utf8"));

  // The model layer, with the raw answer's language kept on the side (the validated reading does not carry it).
  let language: string | null = null;
  const reader = createModelInterpreter(async (params) => {
    const message = await configured.createMessage(params);
    const call = message.content.find((block) => block.type === "tool_use");
    const input = call?.type === "tool_use" ? (call.input as { language?: unknown }) : null;
    language = typeof input?.language === "string" ? input.language : null;
    return message;
  }, configured.model);

  const records = [];
  for (const sentence of sentences) {
    language = null;
    const record = await evaluateSentence(sentence, async (text) => ({ reading: await reader(text, { catalog, storeId: store.storeId }), language }), catalog, secrets);
    if (record.status === "failed") record.language = language;
    records.push(record);
    print(record);
  }
  print(summarize(records));
} catch (error) {
  console.error(redactError(error, secrets));
  process.exitCode = 1;
} finally {
  await db.destroy();
}
