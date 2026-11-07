import { dishPrice, isDishAvailable, type Catalog } from "@/server/counter/catalog";
import { OFFERS_PER_CONVERSATION } from "@/lib/ordering/kak-servi-offer";
import type { OfferLevel } from "@/server/robot/settings";
import { waRupiah } from "@/server/order/wa/money";

/*
 * Which one dish Kak Servi may offer next (ADR-107). The server builds the candidates and applies every hard
 * rule here; the model may only pick among what is left (`pick`) and can never add a dish. The wording is a
 * fixed template per tone, with the dish name and the price from the database. Nothing in this file calls a model.
 */

export type OfferWay = "complement" | "together" | "bundle" | "upsize" | "threshold" | "headcount" | "favourite" | "context";

/** One dish the server found worth offering, and why. `promo`: the offer rides on a promo, which needs CRM promo consent. Lower `rank` goes first. */
export interface OfferCandidate {
  dishId: string;
  way: OfferWay;
  rank: number;
  promo?: boolean;
}

export interface OfferContext {
  catalog: Catalog;
  /** Price channel of the guest's order (`dishPrice`). */
  channel: string;
  /** Dishes in the cart now. */
  cartDishIds: ReadonlySet<string>;
  /** Dishes already offered in this conversation; also the count behind the cap of two, and a shown dish is never offered again. */
  shown: readonly string[];
  /** An offer was already made in this turn. */
  offeredThisTurn: boolean;
  /** The guest said no or that is all (`declinesMore`). */
  closed: boolean;
  page: "chat" | "checkout";
  /** The merchant's offer level allows a promo and the guest's CRM consent covers it. */
  promoAllowed: boolean;
  /** The ways the merchant switched on. */
  enabledWays: ReadonlySet<OfferWay>;
  /** Categories whose dishes are never offered (the merchant's list in Studio); a dish in any of them is out. */
  excludedCategoryIds: ReadonlySet<string>;
  /** Whether the dish is on its category and dish schedule now; the caller loads the schedules (`offScheduleLine`). */
  onSchedule: (dishId: string) => boolean;
  /** The dish the model picked among the candidates; anything else is ignored. */
  pick?: string | null;
}

export { OFFERS_PER_CONVERSATION };

/** The ways built so far. The rest (bundle, upsize, threshold, headcount, favourite) are later cards in the PRD and never run. */
const WAYS_BY_LEVEL: Record<OfferLevel, readonly OfferWay[]> = {
  off: [],
  soft: ["complement", "together"],
  active: ["complement", "together", "context"],
};

/** The ways that may run: the level's ways, less the ones the merchant switched off and the ones the guest marked "tidak pas". */
export function enabledWays(level: OfferLevel, switchedOff: readonly string[], notFit: readonly OfferWay[]): Set<OfferWay> {
  return new Set(WAYS_BY_LEVEL[level].filter((way) => !switchedOff.includes(way) && !notFit.includes(way)));
}

/** Rank bands: the merchant's own pairing rules first, then what the store's orders show, then the hour. */
const TOGETHER_RANK = 10_000;
const CONTEXT_RANK = 20_000;

/**
 * The merchant's pairing rules ("when the cart has a dish of this category, suggest these categories") as candidates.
 * A rule applies when the cart holds a dish of its `when` category and none of its suggested categories yet. Within a
 * rule the dishes keep the menu's order; earlier rules rank first.
 */
export function complementCandidates(
  rules: readonly { whenCategoryId: string; suggestCategoryIds: readonly string[] }[],
  catalog: Pick<Catalog, "categories" | "dishes">,
  cartDishIds: ReadonlySet<string>,
): OfferCandidate[] {
  const cartCategories = new Set([...cartDishIds].flatMap((id) => catalog.dishes.get(id)?.categoryIds ?? []));
  const out: OfferCandidate[] = [];
  rules.forEach((rule, index) => {
    if (!cartCategories.has(rule.whenCategoryId) || rule.suggestCategoryIds.some((id) => cartCategories.has(id))) return;
    const dishIds = rule.suggestCategoryIds.flatMap((id) => catalog.categories.find((c) => c.id === id)?.dishIds ?? []);
    [...new Set(dishIds)].forEach((dishId, position) => out.push({ dishId, way: "complement", rank: index * 100 + position }));
  });
  return out;
}

/** "Often ordered together" candidates from the counted pairs of the cart's dishes, strongest first. */
export function togetherCandidates(relatedDishIds: readonly string[]): OfferCandidate[] {
  return relatedDishIds.map((dishId, position) => ({ dishId, way: "together", rank: TOGETHER_RANK + position }));
}

/** Dishes the store's paid orders show are most ordered at this hour on this order type, most ordered first. */
export function contextCandidates(dishIds: readonly string[]): OfferCandidate[] {
  return dishIds.map((dishId, position) => ({ dishId, way: "context", rank: CONTEXT_RANK + position }));
}

export interface Offer {
  dishId: string;
  way: OfferWay;
  name: string;
  /** Integer rupiah from the database. */
  price: number;
}

/** Whether the dish can be sold to this guest right now: on the menu, sold here, available on the channel, in stock, on schedule. */
function sellable(ctx: OfferContext, dishId: string) {
  const dish = ctx.catalog.dishes.get(dishId);
  const excluded = dish?.categoryIds.some((id) => ctx.excludedCategoryIds.has(id));
  return dish && !excluded && dish.kind === "item" && !dish.openPrice && isDishAvailable(dish, ctx.channel) && ctx.onSchedule(dishId) ? dish : null;
}

/** The offer to make in this turn, or null. At most one. */
export function chooseOffer(candidates: readonly OfferCandidate[], ctx: OfferContext): Offer | null {
  if (ctx.closed || ctx.offeredThisTurn || ctx.page === "checkout" || ctx.shown.length >= OFFERS_PER_CONVERSATION) return null;
  const allowed = candidates
    .filter((c) => ctx.enabledWays.has(c.way) && (!c.promo || ctx.promoAllowed) && !ctx.cartDishIds.has(c.dishId) && !ctx.shown.includes(c.dishId) && sellable(ctx, c.dishId))
    .sort((a, b) => a.rank - b.rank);
  const chosen = allowed.find((c) => c.dishId === ctx.pick) ?? allowed[0];
  const dish = chosen && sellable(ctx, chosen.dishId);
  return chosen && dish ? { dishId: dish.id, way: chosen.way, name: dish.name, price: dishPrice(dish, ctx.channel) } : null;
}

export type OfferTone = "santai" | "formal" | "english";

/** The wording of an offer: fixed per tone, only the dish's name and its price from the database. No claim about ingredients, health or halal. */
export function offerText(tone: OfferTone, offer: Pick<Offer, "name" | "price">): string {
  const price = waRupiah(offer.price);
  if (tone === "formal") return `Apakah Anda ingin menambahkan ${offer.name} (${price})? Jika tidak, abaikan saja.`;
  if (tone === "english") return `Want to add ${offer.name} (${price})? If not, just carry on.`;
  return `Sekalian ${offer.name} (${price}), Kak? Kalau tidak, lanjut saja.`;
}
