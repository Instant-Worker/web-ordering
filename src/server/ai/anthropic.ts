import "server-only";
import Anthropic from "@anthropic-ai/sdk";
import type { MessageCreateParamsNonStreaming } from "@anthropic-ai/sdk/resources/messages/messages";
import { EXTRACT_MENU_INSTRUCTIONS, MENU_DRAFT_TOOL } from "./menu-prompt";
import { MenuAssistantError, type MenuAssistant, type MenuFile } from "./menu-assistant";

export const DEFAULT_MENU_MODEL = "claude-sonnet-5";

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
  ) {}

  async extractMenu(files: MenuFile[]): Promise<unknown> {
    let message: Anthropic.Message;
    try {
      message = await this.createMessage(buildExtractRequest(files, this.model));
    } catch (error) {
      throw new MenuAssistantError("AI sedang tidak bisa dihubungi. Coba lagi sebentar lagi.", { cause: error });
    }
    const call = message.content.find((block) => block.type === "tool_use" && block.name === MENU_DRAFT_TOOL.name);
    if (!call || call.type !== "tool_use") {
      throw new MenuAssistantError("AI tidak mengembalikan menu. Coba foto yang lebih jelas.");
    }
    if (message.stop_reason === "max_tokens") {
      throw new MenuAssistantError("Menu terlalu panjang untuk sekali baca. Upload per halaman.");
    }
    return call.input;
  }
}

/** The configured assistant, or null when no API key is set (AI features then show as unavailable). */
export function getMenuAssistant(): MenuAssistant | null {
  const apiKey = process.env.ANTHROPIC_API_KEY;
  if (!apiKey) return null;
  // An explicit base URL, so a host-wide ANTHROPIC_BASE_URL meant for another tool is never picked up.
  const client = new Anthropic({ apiKey, baseURL: process.env.AI_ANTHROPIC_BASE_URL || "https://api.anthropic.com" });
  return new AnthropicMenuAssistant(
    (params) => client.messages.create(params),
    process.env.AI_MENU_MODEL || DEFAULT_MENU_MODEL,
  );
}
