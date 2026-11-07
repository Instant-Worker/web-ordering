import { getPairingSuggestions } from "@/lib/ordering/pairing";
import type { CartLine, MenuItem, MenuSnapshot } from "@/types/ordering";

/** At most this many offers in one conversation (ADR-107). The server's offer engine uses the same number. */
export const OFFERS_PER_CONVERSATION = 2;

export type ChatOfferWay = "complement" | "together";

/** Until the ROB-05 engine adds more ways, `complement` is the only way offered, so "tidak pas" in effect stops all offers. What the chat remembers about offers: how many it showed, ways the guest marked "tidak pas", and a plain "tidak". */
export interface OfferState {
  shown: number;
  stopped: boolean;
  notFit: readonly ChatOfferWay[];
}

export const NO_OFFERS_YET: OfferState = { shown: 0, stopped: false, notFit: [] };

/** The one line under an offer. Only "often ordered together" has a data source behind it; every other way says nothing (ROB-08 R5). */
export function offerReason(way: ChatOfferWay): "together" | null {
  return way === "together" ? "together" : null;
}

/**
 * The next dish to offer after `added` went into the cart, or null. Sample offers in the chat come from the
 * store's own pairing rules ("complement"); featured dishes are not used as filler, so there is nothing to
 * offer when no rule applies.
 */
export function nextOffer(menu: MenuSnapshot, lines: Pick<CartLine, "menuItemId">[], added: MenuItem, state: OfferState): { dish: MenuItem; way: ChatOfferWay } | null {
  if (state.stopped || state.shown >= OFFERS_PER_CONVERSATION || state.notFit.includes("complement")) return null;
  const dish = getPairingSuggestions(menu, [...lines, { menuItemId: added.id }], { limit: 1, includeFeatured: false })[0];
  return dish ? { dish, way: "complement" } : null;
}
