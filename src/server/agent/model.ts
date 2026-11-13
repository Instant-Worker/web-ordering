import "server-only";
import { createAnthropic } from "@ai-sdk/anthropic";

/*
 * The model the agent speaks through. It uses the keys the other AI features already have (ANTHROPIC_API_KEY
 * and AI_ANTHROPIC_BASE_URL, the Kenari subscription) and never a key of its own. Mastra's `url` option
 * speaks the OpenAI protocol, so the Anthropic provider is built here with the same base URL the
 * Anthropic SDK elsewhere in the repo uses.
 */

export const DEFAULT_AGENT_MODEL = "claude-haiku-5-5";

export class AgentUnavailable extends Error {}

export function agentModel(env: Record<string, string | undefined> = process.env) {
  const apiKey = env.ANTHROPIC_API_KEY;
  if (!apiKey) throw new AgentUnavailable("ANTHROPIC_API_KEY is not set");
  const base = (env.AI_ANTHROPIC_BASE_URL || "https://api.anthropic.com").replace(/\/+$/, "");
  return createAnthropic({ apiKey, baseURL: `${base}/v1` })(env.AI_AGENT_MODEL || DEFAULT_AGENT_MODEL);
}
