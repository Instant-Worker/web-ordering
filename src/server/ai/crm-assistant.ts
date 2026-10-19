import "server-only";
import Anthropic from "@anthropic-ai/sdk";
import type { MessageCreateParamsNonStreaming } from "@anthropic-ai/sdk/resources/messages/messages";
import { DEFAULT_TEXT_MODEL } from "./anthropic";
import {
  briefBlock,
  dishListBlock,
  DRAFT_MESSAGE_INSTRUCTIONS,
  DRAFT_MESSAGE_TOOL,
  parseMessageDraft,
  PICK_PROMO_INSTRUCTIONS,
  PICK_PROMO_MAX,
  pickPromoTool,
  type MessageDraft,
  type MessageDraftInput,
  type PromoPickInput,
} from "./crm-prompt";
import { matchPromoIntent } from "@/server/crm/promo-intent";

export { parseMessageDraft, type MessageDraft, type MessageDraftInput };

/** AI help for CRM (ADR-035). Output is unvalidated and passes through `parseMessageDraft`. */
export interface CrmAssistant {
  /** A first draft of a message template from the merchant's own brief. */
  draftMessage(input: MessageDraftInput): Promise<unknown>;
  /** The promo form's choices from the owner's sentence; checked by `checkPromoIntent` before use. */
  pickPromo(input: PromoPickInput): Promise<unknown>;
  /** True for a real model: its choices are labelled "dipilih AI" (PM decision 2 of #400). */
  readonly isModel: boolean;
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

/** Builds the request for one promo pick. Exported for tests. */
export function buildPickRequest(input: PromoPickInput, model: string): MessageCreateParamsNonStreaming {
  const tool = pickPromoTool(input.dishes.map((d) => d.id));
  return {
    model,
    max_tokens: 512,
    system: PICK_PROMO_INSTRUCTIONS,
    tools: [tool],
    tool_choice: { type: "tool", name: tool.name },
    messages: [{ role: "user", content: [dishListBlock(input.dishes), briefBlock(input.sentence.slice(0, PICK_PROMO_MAX))].join("\n\n") }],
  };
}

export class AnthropicCrmAssistant implements CrmAssistant {
  readonly isModel = true;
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

  async pickPromo(input: PromoPickInput): Promise<unknown> {
    let message: Anthropic.Message;
    try {
      message = await this.createMessage(buildPickRequest(input, this.model));
    } catch (error) {
      throw new CrmAssistantError("AI sedang tidak bisa dihubungi. Coba lagi sebentar lagi.", { cause: error });
    }
    const call = message.content.find((block) => block.type === "tool_use" && block.name === "fill_promo_form");
    if (!call || call.type !== "tool_use") throw new CrmAssistantError("AI tidak mengisi pilihan. Coba lagi.");
    return call.input;
  }
}

/**
 * Answers without calling anyone, for development and tests: the brief put into a greeting, so a
 * developer sees the flow work. Never used in production.
 */
export class FakeCrmAssistant implements CrmAssistant {
  readonly isModel = false;
  readonly calls: MessageDraftInput[] = [];
  /** The keyword reading, so the flow works without a key; labelled "dipilih otomatis". */
  async pickPromo(input: PromoPickInput): Promise<unknown> {
    return matchPromoIntent(input.sentence, input.dishes);
  }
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
