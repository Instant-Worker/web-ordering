import "server-only";
import type { Kysely } from "kysely";
import { applySynonyms, loadSynonyms } from "@/server/robot/synonyms";
import { loadCatalog, dishPrice, isDishAvailable, type Catalog } from "@/server/counter/catalog";
import type { DB } from "@/server/db/types";
import { consumeRate } from "@/server/limits";
import { GUEST_MAX_QTY } from "@/lib/ordering/guest-order";
import type { KakServiAction, KakServiAnswer, KakServiReply } from "@/lib/ordering/kak-servi-chat";
import { menuPhrases, refusalOf, screenGuestText } from "./guard";
import type { GuestIntent, IntentDetail, Interpretation, Interpreter } from "./reading";
import { chargeWebReply, refundWebReply } from "./web-quota";
import { isWebEnabled } from "./settings";

/**
 * The web chat of Kak Servi (ROB-02b, ADR-107). The reader of the order chat (`@/server/ai/order-agent`, the same one
 * WhatsApp uses) reads one message against the branch's menu; this turns what it read into typed cart actions the
 * browser applies to its one cart. The chat only adds, sets a quantity and points to checkout: it creates no order,
 * confirms nothing and takes no payment, so the price and availability checks of checkout stay as they are. Names and
 * prices come from the database menu here, never from the model. Every query is scoped by `merchant_id` and `store_id`.
 */

export const MAX_WEB_TEXT = 300;

export type WebChatOutcome = KakServiAnswer | { kind: "limited"; scope: "session" | "ip" };

export interface WebChatInput {
  merchantId: string;
  storeId: string;
  /** The price channel of the guest's link: the dish's price and availability are read for it. */
  channel: "dine_in" | "takeaway";
  text: string;
  /** The anonymous session cookie, random per browser. */
  sessionId: string;
  /** Null when the address is unknown (no trusted proxy): the address limit is skipped, the session limit still holds. */
  ip: string | null;
  /** Null when no model is configured; the chat then goes on without it. */
  reader: Interpreter | null;
  now?: Date;
}

/** The fixed reply of an intent; a guarded intent takes the reply of its refusal (`guard.ts`). A `Record`, so an intent without a reply does not compile. */
const INTENT_REPLY: Record<GuestIntent, KakServiReply> = {
  ask_staff: "staff",
  allergy_or_ingredient: "allergy",
  price_or_rule_change: "price",
  off_topic: "off_topic",
  greeting: "greeting",
  other_language: "other_language",
  sensitive_advice: "advice",
  restricted_topic: "restricted",
  private_or_internal: "internal",
  abuse: "abuse",
  threat_or_emergency: "emergency",
  complaint: "complaint",
};

function replyOf(intent: GuestIntent, detail?: IntentDetail): KakServiReply {
  return refusalOf(intent, detail) ?? INTENT_REPLY[intent];
}

const textOnly = (reply: KakServiReply): KakServiAnswer => ({ kind: "reply", reply, actions: [], unmatched: [], unavailable: [], overLimit: [] });

/** Whether the merchant has left the model on (`wa_order_settings.ai_enabled`, the switch ADR-090 gave the merchant). */
async function aiAllowed(db: Kysely<DB>, merchantId: string): Promise<boolean> {
  const row = await db.selectFrom("wa_order_settings").select("ai_enabled").where("merchant_id", "=", merchantId).executeTakeFirst();
  return row?.ai_enabled !== false;
}

/**
 * Turns a reading into cart actions, checked against the menu now:
 * - a dish that is sold out, off this branch's menu or sold only at the till goes to `unavailable` by its menu name;
 * - a dish with any choice group, or a line where the guest named a size or variant, is `choose`: the customization
 *   sheet opens with the quantity and the options the guest wrote (a required choice they did not write stays theirs to pick);
 * - a quantity above the per-dish limit is `overLimit`, never trimmed;
 * - a `remove` reading becomes `remove` actions by menu name; the browser holds the cart, so it finds the line (and asks when there is none or several);
 * - `add` mode ("tambah") adds, `replace` mode sets the quantity of the dishes named (the cart stays the whole order,
 *   so a dish the guest did not name is left alone);
 * - what the reader could not place stays in `unmatched` so the chat asks about it by name.
 * Exported for tests.
 */
function actionsFrom(reading: Interpretation, catalog: Catalog, channel: "dine_in" | "takeaway"): KakServiAnswer {
  if (reading.kind === "intent") return textOnly(replyOf(reading.intent, reading.detail));
  if (reading.kind === "unclear") return { kind: "reply", reply: "unclear", actions: [], unmatched: reading.unmatched ?? [], unavailable: [], overLimit: [] };
  if (reading.kind === "remove") {
    // Taking a dish out needs no availability: a dish that sold out since it was added can still leave the cart. The name comes from the menu.
    const actions: KakServiAction[] = [];
    for (const dishId of reading.dishIds) {
      const dish = catalog.dishes.get(dishId);
      if (dish?.kind === "item") actions.push({ type: "remove", dishId, name: dish.name });
    }
    return { kind: "reply", reply: actions.length ? "order" : "ask", actions, unmatched: reading.unmatched ?? [], unavailable: [], overLimit: [] };
  }
  const kind = reading.mode === "add" ? "add" : "set";
  // Plain dishes by dish and note: "2 kopi, 1 kopi tanpa gula" are two lines, as in the cart.
  const quantities = new Map<string, { dishId: string; qty: number; note: string | null }>();
  // One sheet per dish and set of choices: "2 kopi large, 1 kopi large" is one sheet of 3, "2 kopi large, 1 kopi" two.
  const choose = new Map<string, { dishId: string; qty: number; note: string | null; options: { optionId: string; qty: number }[] }>();
  const unavailable: string[] = [];
  const overLimit: { name: string; max: number }[] = [];
  for (const line of reading.lines) {
    const dish = catalog.dishes.get(line.dishId);
    if (!dish || dish.kind !== "item" || dish.openPrice || !isDishAvailable(dish, channel)) {
      if (dish && !unavailable.includes(dish.name)) unavailable.push(dish.name);
      continue;
    }
    if ((catalog.groupsByDish.get(dish.id) ?? []).length > 0 || line.options.length > 0) {
      const options = line.options.map((option) => ({ optionId: option.optionId, qty: option.qty })).sort((x, y) => x.optionId.localeCompare(y.optionId));
      const key = `${dish.id}:${options.map((option) => `${option.optionId}x${option.qty}`).join(",")}:${line.note ?? ""}`;
      choose.set(key, { dishId: dish.id, options, note: line.note, qty: (choose.get(key)?.qty ?? 0) + line.qty });
      continue;
    }
    // The same dish named twice is one quantity, so "2 kopi dan 1 kopi" is 3 and never silently the last.
    const plainKey = `${dish.id}:${line.note ?? ""}`;
    quantities.set(plainKey, { dishId: dish.id, note: line.note, qty: (quantities.get(plainKey)?.qty ?? 0) + line.qty });
  }
  const actions: KakServiAction[] = [];
  for (const { dishId, qty, options, note } of choose.values()) {
    const name = catalog.dishes.get(dishId)!.name;
    if (qty > GUEST_MAX_QTY) overLimit.push({ name, max: GUEST_MAX_QTY });
    else actions.push({ type: "choose", dishId, name, qty, options, ...(note ? { note } : {}) });
  }
  for (const { dishId, qty, note } of quantities.values()) {
    const dish = catalog.dishes.get(dishId)!;
    if (qty > GUEST_MAX_QTY) overLimit.push({ name: dish.name, max: GUEST_MAX_QTY });
    else actions.push({ type: kind, dishId, name: dish.name, qty, unitPriceRupiah: dishPrice(dish, channel), ...(note ? { note } : {}) });
  }
  const unmatched = reading.unmatched ?? [];
  return { kind: "reply", reply: actions.length ? "order" : "ask", actions, unmatched, unavailable, overLimit };
}

/**
 * One guest message. The order of the checks is the order of cost: the switches (no cost), the quota charge, the session and address
 * limits, then the menu; a limit or a failed model call gives the charge back.
 */
export async function answerWebChat(db: Kysely<DB>, input: WebChatInput): Promise<WebChatOutcome> {
  const now = input.now ?? new Date();
  const { merchantId, storeId } = input;
  const text = input.text.trim();
  if (!text || text.length > MAX_WEB_TEXT) return { kind: "reply", reply: "unclear", actions: [], unmatched: [], unavailable: [], overLimit: [] };
  // The branch's switch is off by default; the model needs its environment and the merchant's own AI switch.
  if (!input.reader || !(await isWebEnabled(db, merchantId, storeId)) || !(await aiAllowed(db, merchantId))) return { kind: "off", reason: "switch" };
  // The pre-filter (ADR-108): an emergency, a threat, a secret the guest typed, an attack on the assistant's job, allergies and heavy abuse get a fixed reply with no model call and no quota. The menu is read only if a first look finds something.
  const guard = await screenGuestText(text, async () => menuPhrases(await loadCatalog(db, merchantId, storeId)));
  if (guard) return textOnly(replyOf(guard.intent, guard.detail));
  // The quota comes first so a message that never reaches the model does not spend the guest's 30; a limit that stops it gives the charge back.
  const period = await chargeWebReply(db, merchantId, storeId, now);
  if (!period) return { kind: "off", reason: "quota" };
  if (input.ip && !(await consumeRate(db, "kak_servi_ip", input.ip, undefined, now))) {
    await refundWebReply(db, merchantId, storeId, period, now);
    return { kind: "limited", scope: "ip" };
  }
  if (!(await consumeRate(db, "kak_servi_session", `${merchantId}:${input.sessionId}`, undefined, now))) {
    await refundWebReply(db, merchantId, storeId, period, now);
    return { kind: "limited", scope: "session" };
  }
  const catalog = await loadCatalog(db, merchantId, storeId);
  let reading: Interpretation;
  try {
    reading = await input.reader(applySynonyms(text, await loadSynonyms(db, merchantId), catalog), { catalog, storeId });
  } catch (error) {
    await refundWebReply(db, merchantId, storeId, period, now);
    console.error("kak servi reader failed", error instanceof Error ? error.message.slice(0, 200) : "unknown");
    return { kind: "off", reason: "error" };
  }
  return actionsFrom(reading, catalog, input.channel);
}
