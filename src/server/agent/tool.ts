import { createTool } from "@mastra/core/tools";
import { z } from "zod";
import { agentContextSchema, readAgentContext, type AgentContext } from "./context";
import { reportTableSchema, type ReportTable } from "./report-table";

/*
 * A tool the agent may call. Two rules the wrapper enforces so no tool author can forget them (ADR-120):
 * the input schema never names a merchant, store or person (they come from the session's request
 * context), and a run without that context fails closed.
 */

export const FORBIDDEN_INPUT_KEYS = ["merchantid", "merchant_id", "storeid", "store_id", "actorid", "actor_id", "membershipid", "membership_id", "userid", "user_id"];

/** The forbidden names found anywhere in a schema, nested objects and arrays included. */
export function forbiddenInputKeys(schema: z.ZodType): string[] {
  const found: string[] = [];
  const walk = (node: unknown) => {
    if (Array.isArray(node)) return node.forEach(walk);
    if (!node || typeof node !== "object") return;
    for (const [key, value] of Object.entries(node)) {
      if (key === "properties" && value && typeof value === "object") {
        for (const name of Object.keys(value)) if (FORBIDDEN_INPUT_KEYS.includes(name.toLowerCase())) found.push(name);
      }
      walk(value);
    }
  };
  walk(z.toJSONSchema(schema, { io: "input" }));
  return found;
}

export function defineAgentTool<I extends z.ZodType, O extends z.ZodType>(definition: {
  id: string;
  description: string;
  inputSchema: I;
  outputSchema: O;
  run: (input: z.infer<I>, context: AgentContext) => Promise<z.infer<O>>;
}) {
  const bad = forbiddenInputKeys(definition.inputSchema);
  if (bad.length) throw new Error(`Tool ${definition.id} takes ${bad.join(", ")} as input; it must come from the session`);
  return createTool({
    id: definition.id,
    description: definition.description,
    inputSchema: definition.inputSchema,
    outputSchema: definition.outputSchema,
    requestContextSchema: agentContextSchema,
    // The casts only bridge two generic names for the same output type; `run` is typed by the tool's own schemas.
    execute: async (input, context) => {
      const result = await definition.run(input as z.infer<I>, readAgentContext(context?.requestContext));
      return collectTable(context?.requestContext, result) as never;
    },
  });
}

/**
 * A run keeps the tables its tools made (request context key `tables`) and gives each a `ref`, so the
 * model can point at a figure in it and the server can fill that slot. Outside a run nothing is kept.
 */
function collectTable<T>(requestContext: { get(key: string): unknown } | undefined, result: T): T {
  const tables = requestContext?.get("tables");
  const table = reportTableSchema.safeParse(result);
  if (!Array.isArray(tables) || !table.success) return result;
  const numbered: ReportTable = { ...table.data, ref: `t${tables.length + 1}` };
  tables.push(numbered);
  return numbered as T;
}
