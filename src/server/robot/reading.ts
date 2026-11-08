import type { Catalog } from "@/server/counter/catalog";
import type { GuestItemInput } from "@/server/order/place";

/*
 * Reading what a guest wrote into lines of the menu (ADR-090). The reader only ever returns ids that exist in
 * the branch's menu and quantities; the server then checks them as it checks the web cart (`applyWaLines`), so a
 * reader can be wrong but never decides a price, a stock or an option rule. Part c adds the one that calls a
 * model (`getOrderInterpreter` in `@/server/ai/order-agent`). Here is the contract; the exact-name reader for
 * tests lives in `tests/exact-interpreter.ts`.
 */

/** What a guest's message is when it is not an order: the conversation answers each from a fixed text, never from the model's words. */
export type GuestIntent =
  | "ask_staff"
  | "allergy_or_ingredient"
  | "price_or_rule_change"
  | "off_topic"
  | "greeting"
  | "other_language"
  // Guardrails (ADR-108): each is a refusal or a hand-over from a fixed text, see `guard.ts`.
  | "sensitive_advice"
  | "restricted_topic"
  | "private_or_internal"
  | "abuse"
  | "threat_or_emergency"
  | "complaint";

/** Which fixed text answers an intent that has more than one (`guard.ts` `refusalOf`). Only the server's pre-filter sets it; a model-read intent takes the default of its kind. */
export type IntentDetail = "emergency" | "threat" | "self_harm" | "secret" | "injection";

/** Tokens of one model call, for the cost note on the message (never the text). */
export interface ModelUsage {
  input: number;
  output: number;
}

export type Interpretation =
  /**
   * `replace`: these lines are the whole order. `add`: they come on top of what the draft already has. `unmatched`:
   * what the guest asked for that is not on the menu or could not be told apart (ADR-106); the conversation asks
   * about each by name, and the lines stay as they are until the guest answers.
   */
  | { kind: "order"; lines: GuestItemInput[]; mode: "replace" | "add"; unmatched?: string[]; usage?: ModelUsage }
  /**
   * `remove`: take these dishes out of the draft or cart, the whole line and not a part of it. The reader gives only
   * ids from the menu; whether the dish is in the draft, and which of several lines of it, is for the conversation
   * to check, and it asks when it cannot tell. `unmatched` as above.
   */
  | { kind: "remove"; dishIds: string[]; unmatched?: string[]; usage?: ModelUsage }
  | { kind: "intent"; intent: GuestIntent; detail?: IntentDetail; usage?: ModelUsage }
  /** `unmatched`: the parts the reader could not place, when it knows which; the guest is asked about them by name. */
  | { kind: "unclear"; unmatched?: string[]; usage?: ModelUsage };

export interface InterpretContext {
  catalog: Catalog;
  storeId: string;
}

/**
 * `metered` marks a reader that calls a model: each message it reads is charged to the merchant's AI quota
 * (`quota.ts`), it can fail for a moment (`modelgagal`), and the merchant can switch it off (`ai_enabled`).
 */
export type Interpreter = ((text: string, context: InterpretContext) => Promise<Interpretation>) & { metered?: true };
