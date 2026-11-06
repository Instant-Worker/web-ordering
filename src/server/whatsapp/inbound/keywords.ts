import { keywordOf } from "@/server/crm/wa-guard";

/*
 * The guest keywords of ADR-091, in one list. A keyword counts only when it is the whole message, give
 * or take case, spaces and punctuation (D17); a sentence that contains it is not one. The order of
 * handling is the router's (`decide`); this file only says what a word is and how each is treated:
 *   exemptFromLimit  the 6-a-minute and 30-an-hour cap does not apply (the BERHENTI family, D7);
 *   needsSwitch      the merchant's "Balas pesan tamu di WhatsApp" switch must be on (D6).
 * The order agent (ADR-090) adds its entries here without touching the CRM ones: `handler: "order"` marks
 * them, and the router sends those to the order conversation. YA and LANJUT stay CRM's; there is no "yes".
 */

/**
 * Every id the classifier can return. Not every id reaches every handler: "stop" and "stop_all" go to the
 * BERHENTI path in the router and never to `answerKeyword`, which takes "points", "stamps", "vouchers"
 * and "help" only (its `Pick` type). A new id needs a handler in `decide`, or it falls to the notice.
 */
export type KeywordId = "stop" | "stop_all" | "points" | "stamps" | "vouchers" | "redeem" | "continue" | "yes" | "help" | OrderCommand;

/** The five commands of the order conversation (ADR-090): BENAR, GANTI, TAMBAH, BATAL, and STAF at any time. */
export type OrderCommand = "order_confirm" | "order_change" | "order_add" | "order_cancel" | "order_staff";

export interface KeywordEntry {
  id: KeywordId;
  words: readonly string[];
  exemptFromLimit: boolean;
  needsSwitch: boolean;
  /** Absent: the CRM answers it. "order": the order conversation does, and only for a number that has one. */
  handler?: "order";
}

export const KEYWORDS: readonly KeywordEntry[] = [
  { id: "stop", words: ["BERHENTI", "STOP", "STOP PROMO"], exemptFromLimit: true, needsSwitch: false },
  { id: "stop_all", words: ["STOP SEMUA"], exemptFromLimit: true, needsSwitch: false },
  // STEMPEL is another name for POIN in both modes (D5); the answer follows the merchant's mode.
  { id: "points", words: ["POIN"], exemptFromLimit: false, needsSwitch: true },
  { id: "stamps", words: ["STEMPEL"], exemptFromLimit: false, needsSwitch: true },
  { id: "vouchers", words: ["VOUCHER"], exemptFromLimit: false, needsSwitch: true },
  // TUKAR lists the rewards, LANJUT confirms the one picked (D2).
  { id: "redeem", words: ["TUKAR"], exemptFromLimit: false, needsSwitch: true },
  { id: "continue", words: ["LANJUT"], exemptFromLimit: false, needsSwitch: true },
  // YA answers the struk's request for promo consent (part e).
  { id: "yes", words: ["YA"], exemptFromLimit: false, needsSwitch: true },
  { id: "help", words: ["BANTUAN"], exemptFromLimit: false, needsSwitch: true },
  // The English words are the whole word, like the Indonesian ones (PM ordering, 3 Nov). The order switch is the merchant's own, read by the conversation.
  { id: "order_confirm", words: ["BENAR", "CONFIRM"], exemptFromLimit: false, needsSwitch: false, handler: "order" },
  { id: "order_change", words: ["GANTI", "CHANGE"], exemptFromLimit: false, needsSwitch: false, handler: "order" },
  { id: "order_add", words: ["TAMBAH", "ADD"], exemptFromLimit: false, needsSwitch: false, handler: "order" },
  { id: "order_cancel", words: ["BATAL", "CANCEL"], exemptFromLimit: false, needsSwitch: false, handler: "order" },
  { id: "order_staff", words: ["STAF", "STAFF"], exemptFromLimit: false, needsSwitch: false, handler: "order" },
];

/** The order commands as a set, for the router. */
export const isOrderCommand = (c: Classified): c is { kind: "keyword"; id: OrderCommand } => c.kind === "keyword" && KEYWORDS.some((entry) => entry.id === c.id && entry.handler === "order");

export type Classified = { kind: "keyword"; id: Exclude<KeywordId, OrderCommand> } | { kind: "keyword"; id: OrderCommand } | { kind: "number"; value: number } | { kind: "other" };

/** A choice from an open list is one or two digits, nothing else. */
const NUMBER = /^[0-9]{1,2}$/;

export function classify(text: string): Classified {
  const words = keywordOf(text);
  for (const entry of KEYWORDS) if (entry.words.includes(words)) return { kind: "keyword", id: entry.id };
  if (NUMBER.test(words)) return { kind: "number", value: Number(words) };
  return { kind: "other" };
}

/** The words registered twice, for the test that refuses a keyword in two entries. */
export function duplicateWords(entries: readonly KeywordEntry[] = KEYWORDS): string[] {
  const seen = new Set<string>();
  const twice = new Set<string>();
  for (const word of entries.flatMap((e) => e.words)) (seen.has(word) ? twice : seen).add(word);
  return [...twice];
}

/** BERHENTI, STOP, STOP PROMO and STOP SEMUA: always served, never counted, never held back (D7). */
export const isStopFamily = (c: Classified) => c.kind === "keyword" && (c.id === "stop" || c.id === "stop_all");
