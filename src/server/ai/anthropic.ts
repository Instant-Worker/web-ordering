import "server-only";
import Anthropic from "@anthropic-ai/sdk";
import type { MessageCreateParamsNonStreaming } from "@anthropic-ai/sdk/resources/messages/messages";
import {
  DESCRIBE_DISH_INSTRUCTIONS,
  DESCRIBE_DISH_TOOL,
  EXTRACT_MENU_INSTRUCTIONS,
  MENU_DRAFT_TOOL,
  SUGGEST_CUSTOMIZATIONS_INSTRUCTIONS,
  SUGGEST_CUSTOMIZATIONS_TOOL,
  describeDishContext,
} from "./menu-prompt";
import { MenuAssistantError, type DishContext, type MenuAssistant, type MenuFile } from "./menu-assistant";

export const DEFAULT_MENU_MODEL = "claude-sonnet-5";
/** Short text tasks (descriptions, suggestions) use the smaller, faster model. */
export const DEFAULT_TEXT_MODEL = "claude-haiku-4-5-20251001";

type CreateMessage = (params: MessageCreateParamsNonStreaming) => Promise<Anthropic.Message>;

/** Builds the request for one menu read. Exported for tests. */
export function buildExtractRequest(files: MenuFile[], model: string): MessageCreateParamsNonStreaming {
  return {
    model,
    max_tokens: 16000,
    system: EXTRACT_MENU_INSTRUCTIONS,
    tools: [MENU_DRAFT_TOOL],
    tool_choice: { type: "tool", name: MENU_DRAFT_TOOL.name },
    messages: [
      {
        role: "user",
        content: [
          ...files.map((file) =>
            file.mediaType === "application/pdf"
              ? {
                  type: "document" as const,
                  source: { type: "base64" as const, media_type: file.mediaType, data: file.data.toString("base64") },
                }
              : {
                  type: "image" as const,
                  source: { type: "base64" as const, media_type: file.mediaType, data: file.data.toString("base64") },
                },
          ),
          { type: "text" as const, text: "Transcribe this menu with record_menu." },
        ],
      },
    ],
  };
}

export class AnthropicMenuAssistant implements MenuAssistant {
  constructor(
    private readonly createMessage: CreateMessage,
    private readonly model: string = DEFAULT_MENU_MODEL,
    private readonly textModel: string = DEFAULT_TEXT_MODEL,
  ) {}

  /** Sends one request that must answer through `toolName`, and returns that tool's input. */
  private async callTool(request: MessageCreateParamsNonStreaming, toolName: string): Promise<unknown> {
    let message: Anthropic.Message;
    try {
      message = await this.createMessage(request);
    } catch (error) {
      throw new MenuAssistantError("AI sedang tidak bisa dihubungi. Coba lagi sebentar lagi.", { cause: error });
    }
    const call = message.content.find((block) => block.type === "tool_use" && block.name === toolName);
    if (!call || call.type !== "tool_use") {
      throw new MenuAssistantError("AI tidak memberi jawaban. Coba lagi.");
    }
    if (message.stop_reason === "max_tokens") {
      throw new MenuAssistantError("Jawaban AI terpotong. Coba dengan isi yang lebih sedikit.");
    }
    return call.input;
  }

  async extractMenu(files: MenuFile[]): Promise<unknown> {
    try {
      return await this.callTool(buildExtractRequest(files, this.model), MENU_DRAFT_TOOL.name);
    } catch (error) {
      if (error instanceof MenuAssistantError && error.message.startsWith("AI tidak memberi")) {
        throw new MenuAssistantError("AI tidak mengembalikan menu. Coba foto yang lebih jelas.");
      }
      if (error instanceof MenuAssistantError && error.message.startsWith("Jawaban AI terpotong")) {
        throw new MenuAssistantError("Menu terlalu panjang untuk sekali baca. Upload per halaman.");
      }
      throw error;
    }
  }

  describeDish(dish: DishContext): Promise<unknown> {
    return this.callTool(
      buildTextRequest(DESCRIBE_DISH_INSTRUCTIONS, DESCRIBE_DISH_TOOL, dish, this.textModel),
      DESCRIBE_DISH_TOOL.name,
    );
  }

  suggestCustomizations(dish: DishContext): Promise<unknown> {
    return this.callTool(
      buildTextRequest(SUGGEST_CUSTOMIZATIONS_INSTRUCTIONS, SUGGEST_CUSTOMIZATIONS_TOOL, dish, this.textModel),
      SUGGEST_CUSTOMIZATIONS_TOOL.name,
    );
  }
}

/** Builds a request for one of the short dish helpers. Exported for tests. */
export function buildTextRequest(
  system: string,
  tool: { name: string; description: string; input_schema: Anthropic.Tool.InputSchema },
  dish: DishContext,
  model: string,
): MessageCreateParamsNonStreaming {
  return {
    model,
    max_tokens: 1024,
    system,
    tools: [tool],
    tool_choice: { type: "tool", name: tool.name },
    messages: [{ role: "user", content: describeDishContext(dish) }],
  };
}

/** The configured assistant, or null when no API key is set (AI features then show as unavailable). */
export function getMenuAssistant(): MenuAssistant | null {
  const apiKey = process.env.ANTHROPIC_API_KEY;
  if (!apiKey) return null;
  // An explicit base URL, so a host-wide ANTHROPIC_BASE_URL meant for another tool is never picked up.
  // A menu photo import can take a minute; past 90 s the staff member is better off trying again.
  const client = new Anthropic({
    apiKey,
    baseURL: process.env.AI_ANTHROPIC_BASE_URL || "https://api.anthropic.com",
    timeout: 90_000,
    maxRetries: 1,
  });
  return new AnthropicMenuAssistant(
    (params) => client.messages.create(params),
    process.env.AI_MENU_MODEL || DEFAULT_MENU_MODEL,
    process.env.AI_TEXT_MODEL || DEFAULT_TEXT_MODEL,
  );
}
