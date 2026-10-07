import "server-only";
import Anthropic from "@anthropic-ai/sdk";
import type { MessageCreateParamsNonStreaming } from "@anthropic-ai/sdk/resources/messages/messages";
import { DEFAULT_TEXT_MODEL } from "./anthropic";
import { briefBlock, DRAFT_MESSAGE_INSTRUCTIONS, DRAFT_MESSAGE_TOOL, parseMessageDraft, type MessageDraft, type MessageDraftInput } from "./crm-prompt";

export { parseMessageDraft, type MessageDraft, type MessageDraftInput };

/** AI help for CRM (ADR-035). Output is unvalidated and passes through `parseMessageDraft`. */
export interface CrmAssistant {
  /** A first draft of a message template from the merchant's own brief. */
  draftMessage(input: MessageDraftInput): Promise<unknown>;
}

export class CrmAssistantError extends Error {}

type CreateMessage = (params: MessageCreateParamsNonStreaming) => Promise<Anthropic.Message>;

/** Builds the request for one draft. Exported for tests. */
export function buildDraftRequest(input: MessageDraftInput, model: string): MessageCreateParamsNonStreaming {
  const variables = input.variables.map((v) => `{{${v.key}}}: ${v.label}`).join("\n");
  return {
    model,
    max_tokens: 1024,
    system: DRAFT_MESSAGE_INSTRUCTIONS,
    tools: [DRAFT_MESSAGE_TOOL],
    tool_choice: { type: "tool", name: DRAFT_MESSAGE_TOOL.name },
    messages: [
      {
        role: "user",
        content: [
          `Merchant: ${input.merchantName}`,
          `Channel: ${input.channel === "whatsapp" ? "WhatsApp" : "email"}`,
          `Purpose: ${input.purpose === "marketing" ? "promotion (sent only to members who agreed)" : "transactional"}`,
          `Variables you may use:\n${variables}`,
          briefBlock(input.brief),
        ].join("\n\n"),
      },
    ],
  };
}

export class AnthropicCrmAssistant implements CrmAssistant {
  constructor(
    private readonly createMessage: CreateMessage,
    private readonly model: string = DEFAULT_TEXT_MODEL,
  ) {}

  async draftMessage(input: MessageDraftInput): Promise<unknown> {
    let message: Anthropic.Message;
    try {
      message = await this.createMessage(buildDraftRequest(input, this.model));
    } catch (error) {
      throw new CrmAssistantError("AI sedang tidak bisa dihubungi. Coba lagi sebentar lagi.", { cause: error });
    }
    const call = message.content.find((block) => block.type === "tool_use" && block.name === DRAFT_MESSAGE_TOOL.name);
    if (!call || call.type !== "tool_use" || message.stop_reason === "max_tokens") throw new CrmAssistantError("AI tidak memberi draf. Coba lagi.");
    return call.input;
  }
}

/**
 * Answers without calling anyone, for development and tests: the brief put into a greeting, so a
 * developer sees the flow work. Never used in production.
 */
export class FakeCrmAssistant implements CrmAssistant {
  readonly calls: MessageDraftInput[] = [];
  async draftMessage(input: MessageDraftInput): Promise<unknown> {
    this.calls.push(input);
    const body = `Halo {{nama}}, ${input.brief.trim()}`.slice(0, 1024);
    return { subject: input.channel === "email" ? input.brief.trim().slice(0, 80) : null, body };
  }
}

/**
 * The configured assistant: Claude with ANTHROPIC_API_KEY; without it the fake outside production,
 * and null in production (the button is then hidden).
 */
export function getCrmAssistant(env: Record<string, string | undefined> = process.env): CrmAssistant | null {
  const apiKey = env.ANTHROPIC_API_KEY;
  if (!apiKey) return env.NODE_ENV === "production" ? null : new FakeCrmAssistant();
  // The same client settings as the menu helpers (src/server/ai/anthropic.ts); a draft is short.
  const client = new Anthropic({ apiKey, baseURL: env.AI_ANTHROPIC_BASE_URL || "https://api.anthropic.com", timeout: 30_000, maxRetries: 1 });
  return new AnthropicCrmAssistant((params) => client.messages.create(params), env.AI_TEXT_MODEL || DEFAULT_TEXT_MODEL);
}
