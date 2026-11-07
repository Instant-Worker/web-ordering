import { dishPrice, isSoldOut, type Catalog } from "@/server/counter/catalog";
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
  /** Whether the dish is on its category and dish schedule now; the caller loads the schedules (`offScheduleLine`). */
  onSchedule: (dishId: string) => boolean;
  /** The dish the model picked among the candidates; anything else is ignored. */
  pick?: string | null;
}

export const OFFERS_PER_CONVERSATION = 2;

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
  if (!dish || dish.kind !== "item" || !dish.isActive || dish.notSoldHere || dish.openPrice || isSoldOut(dish)) return null;
  if (dish.channelPrices.get(ctx.channel)?.isAvailable === false || !ctx.onSchedule(dishId)) return null;
  return dish;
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

export type OfferTone = "santai" | "formal" | "english";

/** The wording of an offer: fixed per tone, only the dish's name and its price from the database. No claim about ingredients, health or halal. */
export function offerText(tone: OfferTone, offer: Pick<Offer, "name" | "price">): string {
  const price = waRupiah(offer.price);
  if (tone === "formal") return `Apakah Anda ingin menambahkan ${offer.name} (${price})? Jika tidak, abaikan saja.`;
  if (tone === "english") return `Want to add ${offer.name} (${price})? If not, just carry on.`;
  return `Sekalian ${offer.name} (${price}), Kak? Kalau tidak, lanjut saja.`;
}
