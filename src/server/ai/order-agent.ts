import "server-only";
import Anthropic from "@anthropic-ai/sdk";
import type { MessageCreateParamsNonStreaming } from "@anthropic-ai/sdk/resources/messages/messages";
import type { Catalog } from "@/server/counter/catalog";
import type { GuestItemInput } from "@/server/order/place";
import type { GuestIntent, Interpretation, Interpreter, ModelUsage } from "@/server/robot/reading";
import { menuSnapshot, ORDER_INSTRUCTIONS, ORDER_TOOL } from "./order-prompt";
import { contentWords, isAmbiguous, leftoverWords, mentionsMenu, namesDish, partWith, quotedIn, uncoveredParts } from "./order-words";

/*
 * The model reader of the order chat (ADR-090, part c; its checks ADR-106). One call per message with one forced tool, no tool loop and
 * no retry (a retry would count twice against the quota). It returns a typed reading; the server drops or refuses
 * anything that is not in the branch's menu, and builds every reply from fixed texts.
 */

type CreateMessage = (params: MessageCreateParamsNonStreaming) => Promise<Anthropic.Message>;

const NOTE_MAX = 80;
const NAME_MAX = 60;
/** The model reports the number as written; the order's own limit (`GUEST_MAX_QTY`, the store's cap) is the server's to apply, so the guest hears it. This is only a sanity bound. */
export const QTY_READ_MAX = 9999;
const OPTION_QTY_MAX = 99;
const INTENTS: Record<string, GuestIntent | "order" | "add_to_order" | "remove_from_order" | "unclear"> = {
  order: "order",
  add_to_order: "add_to_order",
  remove_from_order: "remove_from_order",
  ask_staff: "ask_staff",
  allergy_or_ingredient: "allergy_or_ingredient",
  price_or_rule_change: "price_or_rule_change",
  off_topic: "off_topic",
  greeting: "greeting",
  sensitive_advice: "sensitive_advice",
  restricted_topic: "restricted_topic",
  private_or_internal: "private_or_internal",
  abuse: "abuse",
  threat_or_emergency: "threat_or_emergency",
  complaint: "complaint",
  unclear: "unclear",
};
/** A refusing intent on a message that names a dish is not trusted: the guest is asked again, not refused (ADR-108). An emergency and a complaint are always kept. */
const REFUSALS_THAT_YIELD_TO_MENU = new Set<string>(["off_topic", "greeting", "sensitive_advice", "restricted_topic", "private_or_internal", "abuse"]);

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
const wholeQty = (value: unknown, max: number): number | null => (typeof value === "number" && Number.isInteger(value) && value >= 1 && value <= max ? value : null);
const quoteOf = (value: unknown, text: string): string | null => (typeof value === "string" && value.trim() && quotedIn(value, text) ? value.trim().slice(0, NAME_MAX) : null);

/**
 * The model's answer checked against the branch's menu and the guest's own words (ADR-106). Never silent:
 * - a quantity that is not a whole number from 1 up (0, a fraction) makes the reading unclear, and is never rounded;
 * - a dish needs a quote of the guest's words that names it; a dish the quote does not name, or that the quote leaves
 *   ambiguous between two, becomes an unmatched item to ask about, not a guess;
 * - an option needs a quote that adds something to the dish's own: the guest must have said the size or variant, or the server drops it and asks about the words left over, and the draft asks for a required choice;
 * - a size or variant word in the line's part of the message that no quote carries ("es" in "1 es kopi susu") is asked about;
 * - a note must be words the guest wrote in the line's own part of the message;
 * - every part of the message the model neither placed nor reported is added to the unmatched items;
 * - a message that names a menu word is never a greeting, small talk or "another language";
 * - removing names whole dishes: a dish needs the same quote and match as above, and a quantity makes the reading unclear (a part of a line is never guessed).
 * A line with an option that does not belong to its dish, or an id off the menu with no words behind it, makes the whole reading unclear. Exported for tests.
 */
export function validateReading(input: unknown, catalog: Catalog, text: string, usage?: ModelUsage): Interpretation {
  if (!isRecord(input)) return { kind: "unclear", usage };
  const intent = typeof input.intent === "string" ? INTENTS[input.intent] : undefined;
  if (input.language === "other" || (intent && REFUSALS_THAT_YIELD_TO_MENU.has(intent))) {
    // A short Indonesian order ("satu espresso") is not another language, small talk or a refusal.
    if (mentionsMenu(text, catalog)) return { kind: "unclear", usage };
    if (input.language === "other") return { kind: "intent", intent: "other_language", usage };
    return { kind: "intent", intent: intent as GuestIntent, usage };
  }
  if (!intent || intent === "unclear") return { kind: "unclear", usage };
  if (intent !== "order" && intent !== "add_to_order" && intent !== "remove_from_order") return { kind: "intent", intent, usage };
  const items = Array.isArray(input.items) ? input.items : [];
  if (items.length > 20) return { kind: "unclear", usage };
  const unmatched: string[] = [];
  const covered: string[] = [];
  for (const name of Array.isArray(input.unmatched) ? input.unmatched.slice(0, 20) : []) {
    const quote = quoteOf(name, text);
    if (!quote) continue;
    unmatched.push(quote);
    covered.push(quote);
  }
  const lines: GuestItemInput[] = [];
  const removed: string[] = [];
  for (const raw of items) {
    const quote = isRecord(raw) ? quoteOf(raw.quote, text) : null;
    if (!isRecord(raw) || typeof raw.dishId !== "string" || !quote) return { kind: "unclear", usage };
    if (intent === "remove_from_order") {
      // A number would be a part of a line ("kurangi 1"): not guessed, the guest is asked.
      if (raw.qty !== undefined && raw.qty !== null) return { kind: "unclear", usage };
      covered.push(quote);
      const target = catalog.dishes.get(raw.dishId);
      if (!target || target.kind !== "item" || !target.isActive || target.notSoldHere || !namesDish(quote, target.name) || isAmbiguous(quote, target.id, catalog)) unmatched.push(quote);
      else if (!removed.includes(target.id)) removed.push(target.id);
      continue;
    }
    const qty = wholeQty(raw.qty, QTY_READ_MAX);
    if (qty === null) return { kind: "unclear", usage };
    covered.push(quote);
    const dish = catalog.dishes.get(raw.dishId);
    if (!dish || dish.kind !== "item" || !dish.isActive || dish.notSoldHere || !namesDish(quote, dish.name) || isAmbiguous(quote, dish.id, catalog)) {
      unmatched.push(quote);
      continue;
    }
    const allowed = new Set((catalog.groupsByDish.get(dish.id) ?? []).flatMap((group) => group.optionIds));
    const options: GuestItemInput["options"] = [];
    const known = [quote, dish.name];
    let dropped = false;
    for (const choice of Array.isArray(raw.options) ? raw.options : []) {
      if (!isRecord(choice) || typeof choice.optionId !== "string" || !allowed.has(choice.optionId)) return { kind: "unclear", usage };
      const optionQty = choice.qty === undefined ? 1 : wholeQty(choice.qty, OPTION_QTY_MAX);
      if (optionQty === null) return { kind: "unclear", usage };
      const said = quoteOf(choice.quote, text);
      // Words that are only the dish's own do not choose a size or a variant.
      if (!said || contentWords(said).every((word) => contentWords(quote).includes(word))) {
        dropped = true;
        continue;
      }
      covered.push(said);
      known.push(said);
      options.push({ optionId: choice.optionId, qty: optionQty, options: [] });
    }
    // A note must be words the guest wrote in this line's own part of the message ("1 kopi susu, 1 pizza" does not give the kopi a note "pizza"); otherwise it is the model's own, it is dropped, and covers nothing.
    const note = typeof raw.note === "string" && raw.note.trim() && quotedIn(raw.note, partWith(text, quote)) ? raw.note.trim().slice(0, NOTE_MAX) : null;
    if (note) {
      covered.push(note);
      known.push(note);
    }
    // An option that was dropped, or a size or variant word no quote carries, is asked about by the guest's own words.
    const left = leftoverWords(text, quote, known, dropped);
    if (left.length) unmatched.push(left.join(" "));
    lines.push({ dishId: dish.id, qty, note, options });
  }
  for (const part of uncoveredParts(text, covered)) unmatched.push(part);
  if (intent === "remove_from_order") {
    if (removed.length === 0) return { kind: "unclear", ...(unmatched.length ? { unmatched } : {}), usage };
    return { kind: "remove", dishIds: removed, ...(unmatched.length ? { unmatched } : {}), usage };
  }
  if (lines.length === 0) return { kind: "unclear", ...(unmatched.length ? { unmatched } : {}), usage };
  return { kind: "order", lines, mode: intent === "add_to_order" ? "add" : "replace", ...(unmatched.length ? { unmatched } : {}), usage };
}

/** A reader that calls the model through `createMessage`. A failed call throws; the conversation gives the quota back and says so. */
export function createModelInterpreter(createMessage: CreateMessage, model: string): Interpreter {
  const reader: Interpreter = async (text, { catalog }) => {
    const message = await createMessage(buildOrderRequest(text, catalog, model));
    const usage = { input: message.usage?.input_tokens ?? 0, output: message.usage?.output_tokens ?? 0 };
    if (message.stop_reason === "max_tokens") throw new Error("order reader: answer cut off");
    const call = message.content.find((block) => block.type === "tool_use" && block.name === ORDER_TOOL.name);
    if (!call || call.type !== "tool_use") throw new Error("order reader: no tool answer");
    return validateReading(call.input, catalog, text, usage);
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
