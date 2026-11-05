import type { Catalog } from "@/server/counter/catalog";
import { getOrderInterpreter } from "@/server/ai/order-agent";
import type { GuestItemInput } from "../place";

/*
 * Reading what a guest wrote into lines of the menu (ADR-090). The reader only ever returns ids that exist in
 * the branch's menu and quantities; the server then checks them as it checks the web cart (`applyWaLines`), so a
 * reader can be wrong but never decides a price, a stock or an option rule. Part c adds the one that calls a
 * model. Here is the contract and `exactInterpreter`, which understands only "2x Nama Menu pilihan, ..." with
 * the menu's own names: for development and tests, never switched on in production (`interpreterFor`).
 */

/** What a guest's message is when it is not an order: the conversation answers each from a fixed text, never from the model's words. */
export type GuestIntent = "ask_staff" | "allergy_or_ingredient" | "price_or_rule_change" | "off_topic" | "greeting" | "other_language";

/** Tokens of one model call, for the cost note on the message (never the text). */
export interface ModelUsage {
  input: number;
  output: number;
}

export type Interpretation =
  /** `replace`: these lines are the whole order. `add`: they come on top of what the draft already has. */
  | { kind: "order"; lines: GuestItemInput[]; mode: "replace" | "add"; usage?: ModelUsage }
  | { kind: "intent"; intent: GuestIntent; usage?: ModelUsage }
  | { kind: "unclear"; usage?: ModelUsage };

export interface InterpretContext {
  catalog: Catalog;
  storeId: string;
}

/**
 * `metered` marks a reader that calls a model: each message it reads is charged to the merchant's AI quota
 * (`quota.ts`), it can fail for a moment (`modelgagal`), and the merchant can switch it off (`ai_enabled`).
 */
export type Interpreter = ((text: string, context: InterpretContext) => Promise<Interpretation>) & { metered?: true };

/** Splits on separators that are not inside parentheses. */
function splitTop(text: string): string[] {
  const parts: string[] = [];
  let depth = 0;
  let current = "";
  for (const char of text) {
    if (char === "(") depth++;
    if (char === ")") depth = Math.max(0, depth - 1);
    if (depth === 0 && (char === "," || char === ";" || char === "\n")) {
      parts.push(current);
      current = "";
    } else current += char;
  }
  parts.push(current);
  return parts.map((part) => part.trim()).filter(Boolean);
}

const norm = (text: string) => text.toLowerCase().replace(/\s+/g, " ").trim();

function optionNames(catalog: Catalog, dishId: string): { id: string; name: string }[] {
  const names: { id: string; name: string }[] = [];
  for (const group of catalog.groupsByDish.get(dishId) ?? []) {
    for (const optionId of group.optionIds) {
      const option = catalog.options.get(optionId);
      const child = option ? catalog.dishes.get(option.childDishId) : undefined;
      if (child) names.push({ id: optionId, name: norm(child.name) });
    }
  }
  return names.sort((a, b) => b.name.length - a.name.length);
}

function oneLine(catalog: Catalog, segment: string): GuestItemInput | null {
  const counted = /^(\d{1,2})\s*x?\s+(.+)$/i.exec(segment);
  const qty = counted ? Number(counted[1]) : 1;
  const rest = norm(counted ? counted[2] : segment);
  const dishes = [...catalog.dishes.values()].filter((dish) => dish.kind === "item" && dish.isActive).sort((a, b) => b.name.length - a.name.length);
  const dish = dishes.find((d) => {
    const name = norm(d.name);
    return rest === name || (rest.startsWith(name) && /[\s(,]/.test(rest[name.length]));
  });
  if (!dish || qty < 1) return null;
  let remainder = rest.slice(norm(dish.name).length).replace(/[(),/]/g, " ").trim();
  const options: GuestItemInput["options"] = [];
  const known = optionNames(catalog, dish.id);
  while (remainder) {
    const hit = known.find((option) => remainder === option.name || remainder.startsWith(`${option.name} `));
    if (!hit) return null;
    options.push({ optionId: hit.id, qty: 1, options: [] });
    remainder = remainder.slice(hit.name.length).trim();
  }
  return { dishId: dish.id, qty, note: null, options };
}

/** "2x Kopi Susu Gula Aren (es, kurang manis), 1 Almond Croissant": exact names or nothing. */
export const exactInterpreter: Interpreter = async (text, { catalog }) => {
  const add = /^\s*tambah\b/i.test(text);
  const segments = splitTop(text.replace(/^\s*tambah\b/i, ""));
  const lines: GuestItemInput[] = [];
  for (const segment of segments) {
    const line = oneLine(catalog, segment);
    if (!line) return { kind: "unclear" };
    lines.push(line);
  }
  return lines.length ? { kind: "order", lines, mode: add ? "add" : "replace" } : { kind: "unclear" };
};

/**
 * The reader for this server. `WA_ORDER_INTERPRETER=exact` turns the exact one on outside production, so a
 * developer can talk to the conversation. Otherwise the model reader, when `AI_ORDER_MODEL` and the API key are
 * set; production sets neither until the owner decides. With none, free text is answered as "chat ordering is not
 * available" and the guest is pointed to the menu and to staff.
 */
export function interpreterFor(env: Record<string, string | undefined>): Interpreter | null {
  if (env.WA_ORDER_INTERPRETER === "exact" && env.NODE_ENV !== "production") return exactInterpreter;
  return getOrderInterpreter(env);
}
