import { readArm, writeArm } from "./offer-memory";

/** At most this many offers in one conversation (ADR-107). The server's offer engine uses the same number. */
export const OFFERS_PER_CONVERSATION = 2;

export type ChatOfferWay = "complement" | "together" | "context";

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
  dishId: string;
  way: ChatOfferWay;
  name: string;
  priceRupiah: number;
  text: string;
  reason: "together" | null;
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

/** Asks the server for the next offer after an add. Any failure is "no offer": the chat never waits on it. */
export async function askOffer(merchantSlug: string, input: { channel: "dine_in" | "takeaway"; cartDishIds: string[]; state: OfferState; lang: "id" | "en" }): Promise<ServerOffer | null> {
  try {
    const response = await fetch(`/order/${encodeURIComponent(merchantSlug)}/kak-servi/offer`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ op: "next", channel: input.channel, cartDishIds: input.cartDishIds, shown: input.state.shown, stopped: input.state.stopped, notFit: input.state.notFit, lang: input.lang }),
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
