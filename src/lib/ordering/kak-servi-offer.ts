import type { CartLine } from "@/types/ordering";
import { readArm, writeArm } from "./offer-memory";

/** At most this many offers in one conversation (ADR-107). The server's offer engine uses the same number. */
export const OFFERS_PER_CONVERSATION = 2;

/** The ways the chat shows. The server decides which run; the chat only reports the ones the guest marked "tidak pas". */
export const CHAT_OFFER_WAYS = ["complement", "together", "context", "bundle", "upsize", "threshold", "headcount", "favourite", "newdish"] as const;
export type ChatOfferWay = (typeof CHAT_OFFER_WAYS)[number];

/** What the chat remembers about offers: the dishes it showed, ways the guest marked "tidak pas", and a plain "tidak". The server decides what to offer; this only lets the chat ask for less. */
export interface OfferState {
  shown: readonly string[];
  stopped: boolean;
  notFit: readonly ChatOfferWay[];
}

export const NO_OFFERS_YET: OfferState = { shown: [], stopped: false, notFit: [] };

/** The one line under an offer. Only "often ordered together" has a data source behind it; every other way says nothing (ROB-08 R5). */
export function offerReason(way: ChatOfferWay): "together" | null {
  return way === "together" ? "together" : null;
}

const DECLINES = new Set(["tidak", "ga", "gak", "nggak", "enggak", "tidak usah", "ga usah", "gak usah", "nggak usah", "itu saja", "itu aja", "cukup", "sudah", "udah", "segitu saja", "segitu aja", "no", "no thanks", "that is all", "thats all"]);
const POLITE = /\b(kak|terima kasih|makasih|thanks|thank you|ya|deh|dulu)\b/g;

/**
 * Whether the whole message is a "no" or "that is all". Only a whole short message counts: "tidak pakai gula" is a note on a dish, not a refusal.
 * A missed refusal costs one more offer at most, which the cap of two already bounds.
 */
export function declinesMore(text: string): boolean {
  const plain = text
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s]/gu, "")
    .replace(POLITE, "")
    .replace(/\s+/g, " ")
    .trim();
  return DECLINES.has(plain);
}

/** What the server returns for an offer: the dish and price are read from the database, the text is its fixed template. */
export interface ServerOffer {
  offerId: string;
  /** Null for the threshold nudge and the headcount question. For a size step or extra portions it is the dish already in the cart. */
  dishId: string | null;
  way: ChatOfferWay;
  name: string;
  priceRupiah: number;
  text: string;
  reason: "together" | null;
  action?: OfferAction;
}

/**
 * What a card does besides adding a dish (ROB-05b to 05e). `bundle`: swap one portion of each listed dish for the package, the price being the saving. `upsize`: swap the option of one cart line, the price being the
 * server's difference per item. `portion`: add that many to the line. `nudge`: text only. `question`: ask "Untuk berapa orang?".
 * Each changes the cart only when the guest presses the card's button.
 */
export type OfferAction =
  | { kind: "upsize"; groupId: string; fromOptionId: string; optionId: string; optionName: string }
  | { kind: "bundle"; componentDishIds: string[] }
  | { kind: "portion"; addQuantity: number }
  | { kind: "nudge" }
  | { kind: "question" };

/** A cart line as the server needs it: the dish, every option picked at any level with its parents and quantity, how many portions. */
export interface OfferLine {
  dishId: string;
  options: { id: string; parents: string[]; qty: number }[];
  quantity: number;
  /** The guest wrote a note on the line. The package swap only takes plain lines, as the page does (`findPlainLine`). */
  noted: boolean;
}

/**
 * What the cap of two remembers about an offer: the dish, or the way for a card with no dish. A change to a line already in the
 * cart (size step, extra portions) is kept per way and dish, so one does not hide the other for the same menu.
 */
export function shownKey(way: string, dishId: string | null): string {
  if (dishId && (way === "upsize" || way === "headcount")) return `${way}:${dishId}`;
  return dishId ?? way;
}

/**
 * The guest's arm of the random split (ROB-06a), settled once per tab: the server assigns it from the session and
 * answers with the arm and the assignment id, which the order carries. Null when the lookup fails.
 */
export async function settleArm(merchantSlug: string): Promise<"control" | "core" | "full" | null> {
  const known = readArm(merchantSlug);
  if (known) return known.arm;
  try {
    const response = await fetch(`/order/${encodeURIComponent(merchantSlug)}/kak-servi/arm`, { method: "POST", cache: "no-store" });
    if (!response.ok) return null;
    const body = (await response.json()) as { arm?: unknown; assignmentId?: unknown };
    const arm = body.arm === "control" || body.arm === "core" || body.arm === "full" ? body.arm : null;
    if (arm && typeof body.assignmentId === "string") writeArm(merchantSlug, { arm, assignmentId: body.assignmentId });
    return arm;
  } catch {
    return null;
  }
}

/** The cart as the server reads it: per line the dish, the first-level options picked, and the quantity. */
export function offerLines(lines: readonly CartLine[]): OfferLine[] {
  return lines.map((line) => ({
    dishId: line.menuItemId,
    options: line.selectedModifierOptions.map((option) => ({ id: option.modifierOptionId, parents: option.parentOptionIds ?? [], qty: option.quantity ?? 1 })),
    quantity: line.quantity,
    noted: line.note.length > 0,
  }));
}

/** Asks the server for the next offer after an add. Any failure is "no offer": the chat never waits on it. */
export async function askOffer(merchantSlug: string, input: { channel: "dine_in" | "takeaway"; cartDishIds: string[]; cartLines: OfferLine[]; state: OfferState; lang: "id" | "en" }): Promise<ServerOffer | null> {
  return postOffer(merchantSlug, { op: "next", channel: input.channel, cartDishIds: input.cartDishIds, cartLines: input.cartLines, shown: input.state.shown, stopped: input.state.stopped, notFit: input.state.notFit, lang: input.lang });
}

/** Tells the server how many people the guest chose (5 stands for 5 or more) and gets the portions the cart lacks, or null. */
export async function answerHeadcount(merchantSlug: string, input: { offerId: string; people: number; channel: "dine_in" | "takeaway"; cartDishIds: string[]; cartLines: OfferLine[]; state: OfferState; lang: "id" | "en" }): Promise<ServerOffer | null> {
  return postOffer(merchantSlug, { op: "headcount", offerId: input.offerId, people: input.people, channel: input.channel, cartDishIds: input.cartDishIds, cartLines: input.cartLines, shown: input.state.shown, stopped: input.state.stopped, notFit: input.state.notFit, lang: input.lang });
}

async function postOffer(merchantSlug: string, payload: Record<string, unknown>): Promise<ServerOffer | null> {
  try {
    const response = await fetch(`/order/${encodeURIComponent(merchantSlug)}/kak-servi/offer`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(payload),
      cache: "no-store",
    });
    if (!response.ok) return null;
    const body = (await response.json()) as { offer?: ServerOffer | null };
    return body.offer ?? null;
  } catch {
    return null;
  }
}

/** Tells the server what the guest did with an offer, for the offer log. Fire and forget: a failure changes nothing for the guest. */
export function logOfferEvent(merchantSlug: string, offerId: string, event: "accepted" | "declined" | "not_fit"): void {
  void fetch(`/order/${encodeURIComponent(merchantSlug)}/kak-servi/offer`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ op: "event", offerId, event }),
    cache: "no-store",
    keepalive: true,
  }).catch(() => undefined);
}
