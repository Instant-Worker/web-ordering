import "server-only";
import Anthropic from "@anthropic-ai/sdk";
import type { MessageCreateParamsNonStreaming } from "@anthropic-ai/sdk/resources/messages/messages";
import type { Catalog } from "@/server/counter/catalog";
import type { GuestItemInput } from "@/server/order/place";
import type { GuestIntent, Interpretation, Interpreter, ModelUsage } from "@/server/order/wa/interpreter";
import { menuSnapshot, ORDER_INSTRUCTIONS, ORDER_TOOL } from "./order-prompt";

/*
 * The model reader of the order chat (ADR-090, part c). One call per message with one forced tool, no tool loop and
 * no retry (a retry would count twice against the quota). It returns a typed reading; the server drops or refuses
 * anything that is not in the branch's menu, and builds every reply from fixed texts.
 */

type CreateMessage = (params: MessageCreateParamsNonStreaming) => Promise<Anthropic.Message>;

const NOTE_MAX = 80;
const QTY_MAX = 99;
const INTENTS: Record<string, GuestIntent | "order" | "add_to_order" | "unclear"> = {
  order: "order",
  add_to_order: "add_to_order",
  ask_staff: "ask_staff",
  allergy_or_ingredient: "allergy_or_ingredient",
  price_or_rule_change: "price_or_rule_change",
  off_topic: "off_topic",
  greeting: "greeting",
  unclear: "unclear",
};

/** The request for one guest message. Exported for tests. */
export function buildOrderRequest(text: string, catalog: Catalog, model: string): MessageCreateParamsNonStreaming {
  return {
    model,
    max_tokens: 1024,
    system: `${ORDER_INSTRUCTIONS}\n\nMenu (id | name | choice groups):\n${menuSnapshot(catalog)}`,
    tools: [ORDER_TOOL],
    tool_choice: { type: "tool", name: ORDER_TOOL.name },
    // Angle brackets in the guest's text cannot close the fence.
    messages: [{ role: "user", content: `<guest_message>${text.replace(/[<>]/g, " ")}</guest_message>` }],
  };
}

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);
const wholeQty = (value: unknown): number | null => (typeof value === "number" && Number.isInteger(value) && value >= 1 && value <= QTY_MAX ? value : null);

/**
 * The model's answer checked against the branch's menu. A line with an id that is not on the menu, an option that
 * does not belong to its dish, or a quantity out of range makes the whole reading unclear: the guest is asked
 * again rather than given an order with a line quietly dropped. Exported for tests.
 */
export function validateReading(input: unknown, catalog: Catalog, usage?: ModelUsage): Interpretation {
  if (!isRecord(input)) return { kind: "unclear", usage };
  if (input.language === "other") return { kind: "intent", intent: "other_language", usage };
  const intent = typeof input.intent === "string" ? INTENTS[input.intent] : undefined;
  if (!intent || intent === "unclear") return { kind: "unclear", usage };
  if (intent !== "order" && intent !== "add_to_order") return { kind: "intent", intent, usage };
  if (!Array.isArray(input.items) || input.items.length === 0 || input.items.length > 20) return { kind: "unclear", usage };
  const lines: GuestItemInput[] = [];
  for (const raw of input.items) {
    if (!isRecord(raw) || typeof raw.dishId !== "string") return { kind: "unclear", usage };
    const dish = catalog.dishes.get(raw.dishId);
    const qty = wholeQty(raw.qty);
    if (!dish || dish.kind !== "item" || !dish.isActive || dish.notSoldHere || qty === null) return { kind: "unclear", usage };
    const allowed = new Set((catalog.groupsByDish.get(dish.id) ?? []).flatMap((group) => group.optionIds));
    const options: GuestItemInput["options"] = [];
    for (const choice of Array.isArray(raw.options) ? raw.options : []) {
      if (!isRecord(choice) || typeof choice.optionId !== "string" || !allowed.has(choice.optionId)) return { kind: "unclear", usage };
      const optionQty = choice.qty === undefined ? 1 : wholeQty(choice.qty);
      if (optionQty === null) return { kind: "unclear", usage };
      options.push({ optionId: choice.optionId, qty: optionQty, options: [] });
    }
    const note = typeof raw.note === "string" && raw.note.trim() ? raw.note.trim().slice(0, NOTE_MAX) : null;
    lines.push({ dishId: dish.id, qty, note, options });
  }
  return { kind: "order", lines, mode: intent === "add_to_order" ? "add" : "replace", usage };
}

/** A reader that calls the model through `createMessage`. A failed call throws; the conversation gives the quota back and says so. */
export function createModelInterpreter(createMessage: CreateMessage, model: string): Interpreter {
  const reader: Interpreter = async (text, { catalog }) => {
    const message = await createMessage(buildOrderRequest(text, catalog, model));
    const usage = { input: message.usage?.input_tokens ?? 0, output: message.usage?.output_tokens ?? 0 };
    if (message.stop_reason === "max_tokens") throw new Error("order reader: answer cut off");
    const call = message.content.find((block) => block.type === "tool_use" && block.name === ORDER_TOOL.name);
    if (!call || call.type !== "tool_use") throw new Error("order reader: no tool answer");
    return validateReading(call.input, catalog, usage);
  };
  reader.metered = true;
  return reader;
}

/** The model call and its name from the environment, or null without `AI_ORDER_MODEL` and an API key. */
export function getOrderModel(env: Record<string, string | undefined>): { createMessage: CreateMessage; model: string } | null {
  const model = env.AI_ORDER_MODEL?.trim();
  const apiKey = env.ANTHROPIC_API_KEY;
  if (!model || !apiKey) return null;
  // 20 seconds, no automatic retry: a retry would be a second charge against the quota.
  const client = new Anthropic({ apiKey, baseURL: env.AI_ANTHROPIC_BASE_URL || "https://api.anthropic.com", timeout: 20_000, maxRetries: 0 });
  return { createMessage: (params) => client.messages.create(params), model };
}

/** The configured reader, or null without `AI_ORDER_MODEL` and an API key (the order chat then sends free text to staff). */
export function getOrderInterpreter(env: Record<string, string | undefined>): Interpreter | null {
  const configured = getOrderModel(env);
  return configured && createModelInterpreter(configured.createMessage, configured.model);
}
