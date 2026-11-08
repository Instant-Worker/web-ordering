import "server-only";
import { declinesMore, type OfferAction } from "@/lib/ordering/kak-servi-offer";
import { keywordOf } from "@/server/crm/wa-guard";
import type { GuestItemInput, GuestOptionInput } from "@/server/order/place";
import type { ShownOffer } from "./offer-service";
import type { CartLineInput, LineOption } from "./offers";

/**
 * Kak Servi's offers in the WhatsApp order chat (ROB-05g, ADR-107). The engine is the web chat's (`offerForWa` in offer-service.ts); what is here
 * is what a chat without buttons needs: the offer waiting under the last summary, the words that answer it, and the change it makes to the draft.
 * One offer waits at a time, only for the next message: any other message lets it lapse, and BENAR confirms the summary above it unchanged.
 */

/** What the conversation keeps of an offer while it waits for YA or TIDAK: no guest text, only ids the server made. */
export interface WaPendingOffer {
  offerId: string;
  /** The draft version the guest read the offer under; an answer counts only for that version. */
  version: number;
  dishId: string | null;
  action: Extract<OfferAction, { kind: "upsize" | "bundle" }> | null;
}

/** What waits for an answer after an offer is shown, or null for an offer that asks for nothing (the threshold nudge). */
export function pendingOfferOf(offer: ShownOffer, version: number): WaPendingOffer | null {
  const action = offer.action;
  if (action && action.kind !== "upsize" && action.kind !== "bundle") return null;
  return { offerId: offer.offerId, version, dishId: offer.dishId, action: action ?? null };
}

const isText = (value: unknown): value is string => typeof value === "string" && value.length > 0 && value.length <= 64;

/** The pending offer as stored, checked: the column is the server's own, but a row from an older shape is dropped rather than applied. */
export function readPendingOffer(value: unknown): WaPendingOffer | null {
  if (typeof value !== "object" || value === null) return null;
  const v = value as Record<string, unknown>;
  if (!isText(v.offerId) || typeof v.version !== "number" || !Number.isInteger(v.version)) return null;
  const dishId = isText(v.dishId) ? v.dishId : null;
  const a = v.action;
  if (a === null || a === undefined) return dishId ? { offerId: v.offerId, version: v.version, dishId, action: null } : null;
  if (typeof a !== "object") return null;
  const action = a as Record<string, unknown>;
  if (action.kind === "upsize" && isText(action.groupId) && isText(action.fromOptionId) && isText(action.optionId) && typeof action.optionName === "string") {
    return { offerId: v.offerId, version: v.version, dishId, action: { kind: "upsize", groupId: action.groupId, fromOptionId: action.fromOptionId, optionId: action.optionId, optionName: action.optionName } };
  }
  if (action.kind === "bundle" && Array.isArray(action.componentDishIds) && action.componentDishIds.length > 0 && action.componentDishIds.every(isText) && dishId) {
    return { offerId: v.offerId, version: v.version, dishId, action: { kind: "bundle", componentDishIds: action.componentDishIds as string[] } };
  }
  return null;
}

const FILLER = /\b(kak|deh|dong|aja|saja)\b/g;
/** Words that say yes to an offer, whole message only. "ok", "oke" and "sip" are left out on purpose: after a summary they mean "the order is right", not "add it". */
const ACCEPTS = new Set(["ya", "iya", "yes", "mau", "boleh", "ya mau", "iya mau"]);

/** Whether the whole message says yes to the offer: YA, or a plain "iya", "mau" or "boleh". */
export function acceptsOffer(text: string): boolean {
  const plain = keywordOf(text).toLowerCase();
  return ACCEPTS.has(plain) || ACCEPTS.has(plain.replace(FILLER, " ").replace(/\s+/g, " ").trim());
}

/** What the guest meant by the message when an offer waits: yes, no, or neither (and then the offer lapses). */
export function answerToOffer(text: string): "yes" | "no" | null {
  if (acceptsOffer(text)) return "yes";
  return declinesMore(text) ? "no" : null;
}

function flatten(options: readonly GuestOptionInput[], parents: readonly string[]): LineOption[] {
  return options.flatMap((option) => [{ id: option.optionId, parents, qty: option.qty }, ...flatten(option.options ?? [], [...parents, option.optionId])]);
}

/** The draft's lines in the shape the offer engine reads: every option at any level with its parents, and whether the guest wrote a note on the line. */
export function cartLinesOf(lines: readonly GuestItemInput[]): (CartLineInput & { noted: boolean })[] {
  return lines.map((line) => ({ dishId: line.dishId, options: flatten(line.options, []), quantity: line.qty, noted: Boolean(line.note) }));
}

/**
 * The draft's lines with the offer applied, or null when the lines no longer hold what the offer was made for (the caller then leaves the draft alone).
 * A dish is added as one plain portion; a size step swaps the option on the first line that holds it; a package takes one portion off each plain line
 * of its parts and adds one. The server quotes the result again before anything is shown or ordered.
 */
export function applyWaOffer(lines: readonly GuestItemInput[], pending: WaPendingOffer): GuestItemInput[] | null {
  const action = pending.action;
  if (!action) return pending.dishId ? [...lines, { dishId: pending.dishId, qty: 1, note: null, options: [] }] : null;
  if (action.kind === "upsize") {
    const at = lines.findIndex((line) => line.dishId === pending.dishId && line.options.some((o) => o.optionId === action.fromOptionId));
    if (at < 0) return null;
    return lines.map((line, index) => (index === at ? { ...line, options: line.options.map((o) => (o.optionId === action.fromOptionId ? { optionId: action.optionId, qty: o.qty, options: [] } : o)) } : line));
  }
  if (!pending.dishId) return null;
  let rest = [...lines];
  for (const dishId of action.componentDishIds) {
    const at = rest.findIndex((line) => line.dishId === dishId && line.options.length === 0 && !line.note);
    if (at < 0) return null;
    rest = rest[at]!.qty > 1 ? rest.map((line, index) => (index === at ? { ...line, qty: line.qty - 1 } : line)) : rest.filter((_, index) => index !== at);
  }
  return [...rest, { dishId: pending.dishId, qty: 1, note: null, options: [] }];
}
