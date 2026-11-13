import { RequestContext } from "@mastra/core/request-context";
import { z } from "zod";

/*
 * Who an agent run is for. The values come from the verified Studio session and are put in Mastra's
 * request context by our own code; a tool reads them from there and never from what the model sends, so
 * the model cannot name another merchant or store (ADR-116).
 */

export const agentContextSchema = z.object({
  merchantId: z.uuid(),
  merchantSlug: z.string().min(1),
  /** The stores the staff member may see; null means every store. */
  storeIds: z.array(z.uuid()).nullable(),
  membershipId: z.uuid(),
});
export type AgentContext = z.infer<typeof agentContextSchema>;

export function agentRequestContext(context: AgentContext): RequestContext {
  const requestContext = new RequestContext();
  for (const [key, value] of Object.entries(agentContextSchema.parse(context))) requestContext.set(key, value);
  return requestContext;
}

/** Throws when anything is missing or malformed, so a tool run without a session fails closed. `storeIds` must be present: null means every store, a missing key is not that. */
export function readAgentContext(requestContext: { get(key: string): unknown } | undefined): AgentContext {
  const read = (key: string) => requestContext?.get(key);
  return agentContextSchema.parse({ merchantId: read("merchantId"), merchantSlug: read("merchantSlug"), storeIds: read("storeIds"), membershipId: read("membershipId") });
}
