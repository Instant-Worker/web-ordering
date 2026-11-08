import { dishPrice, isDishAvailable, optionPrice, type Catalog } from "@/server/counter/catalog";
import { OFFERS_PER_CONVERSATION, shownKey } from "@/lib/ordering/kak-servi-offer";
import type { OfferLevel } from "@/server/robot/settings";
import { waRupiah } from "@/server/order/wa/money";

/*
 * Which one dish Kak Servi may offer next (ADR-107). The server builds the candidates and applies every hard
 * rule here; the model may only pick among what is left (`pick`) and can never add a dish. The wording is a
 * fixed template per tone, with the dish name and the price from the database. Nothing in this file calls a model.
 */

export type OfferWay = "complement" | "together" | "bundle" | "upsize" | "threshold" | "headcount" | "favourite" | "newdish" | "context";

/**
 * What a candidate is beyond "add this dish" (ROB-05c to 05e). `upsize` and `portion` change a dish that is already in
 * the cart; `threshold` and `question` have no dish at all (`dishId` is empty).
 */
export type OfferDetail =
  | { kind: "upsize"; groupId: string; fromOptionId: string; optionId: string; optionName: string; optionDishId: string }
  | { kind: "threshold"; reward: string }
  | { kind: "question" }
  | { kind: "portion"; people: number; addQuantity: number }
  | { kind: "bundle"; componentDishIds: string[]; componentNames: string[] };

/** One dish the server found worth offering, and why. `promo`: the offer rides on a promo, which needs CRM promo consent. Lower `rank` goes first. */
export interface OfferCandidate {
  dishId: string;
  way: OfferWay;
  rank: number;
  promo?: boolean;
  detail?: OfferDetail;
  /** The rupiah the offer shows when it is not the dish's price: the size difference, the gap to the threshold, or the extra portions. */
  price?: number;
}

export interface OfferContext {
  catalog: Catalog;
  /** Price channel of the guest's order (`dishPrice`). */
  channel: string;
  /** Dishes in the cart now. */
  cartDishIds: ReadonlySet<string>;
  /** What was already offered in this conversation (the dish, or the way for an offer with no dish); also the count behind the cap of two, and a shown dish is never offered again. The headcount question is not in it. */
  shown: readonly string[];
  /** The question "Untuk berapa orang?" was already asked in this conversation. */
  questionAsked?: boolean;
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

/** The ways built. Bundle, upsize, threshold, headcount, favourite and newdish ask more of the guest than a pairing does, so only the active level runs them. */
const WAYS_BY_LEVEL: Record<OfferLevel, readonly OfferWay[]> = {
  off: [],
  soft: ["complement", "together"],
  active: ["complement", "together", "context", "bundle", "upsize", "threshold", "headcount", "favourite", "newdish"],
};

/** The ways that may run: the level's ways, less the ones the merchant switched off and the ones the guest marked "tidak pas". */
export function enabledWays(level: OfferLevel, switchedOff: readonly string[], notFit: readonly OfferWay[]): Set<OfferWay> {
  return new Set(WAYS_BY_LEVEL[level].filter((way) => !switchedOff.includes(way) && !notFit.includes(way)));
}

/** Rank bands: the merchant's own pairing rules first, then what the store's orders show, then the hour. */
const TOGETHER_RANK = 10_000;
const CONTEXT_RANK = 20_000;
/** A package the cart already holds the parts of, then a size step on a dish in the cart, come right after the merchant's own pairings; the threshold and the question go last. */
const BUNDLE_RANK = 4_000;
const UPSIZE_RANK = 5_000;
/** The guest's own favourites, then a dish that is new to them, go ahead of what the store's orders show for everyone. */
const FAVOURITE_RANK = 6_000;
const NEWDISH_RANK = 8_000;
const THRESHOLD_RANK = 30_000;
const QUESTION_RANK = 40_000;

/** The nudge toward a threshold shows only when the gap is under this share of it (a best-practice assumption). */
export const THRESHOLD_NEAR_PERCENT = 30;
/** Most extra portions the headcount follow-up suggests, and the most a line may reach. */
export const MAX_PORTION_ADD = 4;
export const MAX_LINE_QUANTITY = 99;

/** An option picked on a line: its id, the options it was picked under (outermost first), and how many of it one unit of its parent takes. */
export interface LineOption {
  id: string;
  parents: readonly string[];
  qty: number;
}

/** One cart line as the server reads it: the dish, every option picked on it at any level, how many portions. */
export interface CartLineInput {
  dishId: string;
  options: readonly LineOption[];
  quantity: number;
  /** The guest wrote a note on the line; only `false` counts as a plain line for a package (a page that does not say is not trusted). */
  noted?: boolean;
}

type PricedCatalog = Pick<Catalog, "dishes" | "options" | "groups" | "storeId">;

/** A group is a size or level step when its name says so; the menu has no other marker (assumption, ROB-05c). */
const SIZE_GROUP = /\b(ukuran|size|porsi|tingkat|level)\b/i;

/** A page never sends the same option twice at one place in the tree; the path map and the sum would then disagree, so such a line is not priced. */
export function hasRepeatedPick(line: CartLineInput): boolean {
  return new Set(line.options.map((o) => [...o.parents, o.id].join("/"))).size !== line.options.length;
}

/** One unit of the line: the dish's price on the channel plus every option picked, each as often as one unit takes it (its own quantity times each parent's, the rule of `choicesPriceRupiah`), all prices from the catalog. An id the catalog does not know counts for nothing. */
export function lineUnitPrice(catalog: PricedCatalog, line: CartLineInput, channel: string): number | null {
  const dish = catalog.dishes.get(line.dishId);
  if (!dish || hasRepeatedPick(line)) return null;
  const qtys = new Map(line.options.map((o) => [[...o.parents, o.id].join("/"), o.qty]));
  const extra = line.options.reduce((sum, o) => {
    const option = catalog.options.get(o.id);
    if (!option) return sum;
    let units = o.qty;
    for (let i = 1; i <= o.parents.length; i += 1) units *= qtys.get(o.parents.slice(0, i).join("/")) ?? 1;
    return sum + optionPrice(option, catalog.storeId, channel) * units;
  }, 0);
  return dishPrice(dish, channel) + extra;
}

/** The cart's subtotal from the database prices (an estimate for the nudge; checkout prices the order). */
export function cartSubtotal(catalog: PricedCatalog, lines: readonly CartLineInput[], channel: string): number {
  return lines.reduce((sum, line) => sum + (lineUnitPrice(catalog, line, channel) ?? 0) * line.quantity, 0);
}

/**
 * ROB-05c: for a dish in the cart with a size or level group (one required choice) where the guest picked a step, the next
 * step up that costs more. The price is the difference per item, read from the catalog. A step whose own dish cannot be sold,
 * or that opens more choices, is skipped. The newest line goes first.
 */
export function upsizeCandidates(catalog: PricedCatalog & Pick<Catalog, "groupsByDish">, lines: readonly CartLineInput[], channel: string): OfferCandidate[] {
  const price = (id: string) => optionPrice(catalog.options.get(id)!, catalog.storeId, channel);
  const out: OfferCandidate[] = [];
  lines.forEach((line, index) => {
    for (const group of catalog.groupsByDish.get(line.dishId) ?? []) {
      if (!SIZE_GROUP.test(group.name) || group.minSelect < 1 || group.maxSelect !== 1) continue;
      const picked = group.optionIds.filter((id) => line.options.some((o) => o.id === id && o.parents.length === 0));
      if (picked.length !== 1) continue;
      const steps = group.optionIds
        .filter((id) => {
          const child = catalog.dishes.get(catalog.options.get(id)!.childDishId);
          return price(id) > price(picked[0]!) && child && isDishAvailable(child, channel) && !catalog.groupsByDish.get(child.id)?.length;
        })
        .sort((a, b) => price(a) - price(b));
      const next = steps[0] && catalog.options.get(steps[0]);
      const child = next && catalog.dishes.get(next.childDishId);
      if (!next || !child) continue;
      out.push({
        dishId: line.dishId,
        way: "upsize",
        rank: UPSIZE_RANK + (lines.length - index),
        price: price(next.id) - price(picked[0]!),
        detail: { kind: "upsize", groupId: group.id, fromOptionId: picked[0]!, optionId: next.id, optionName: child.name, optionDishId: child.id },
      });
      break;
    }
  });
  return out;
}

/**
 * ROB-05b: a package the merchant set (a menu item and the 2 to 4 items it replaces) is offered when the cart holds every part as a plain
 * line (no choice picked) and the package costs less than the parts together. The price is that saving per package, read from the catalog
 * for the branch and channel; the package item must be one without choices, as the chat adds it with one press. The biggest saving goes first.
 */
export function bundleCandidates(
  bundles: readonly { bundleDishId: string; componentDishIds: readonly string[] }[],
  catalog: Pick<Catalog, "dishes" | "groupsByDish">,
  lines: readonly CartLineInput[],
  channel: string,
): OfferCandidate[] {
  const plain = new Set(lines.filter((line) => line.options.length === 0 && line.noted === false).map((line) => line.dishId));
  const out: OfferCandidate[] = [];
  for (const bundle of bundles) {
    const dish = catalog.dishes.get(bundle.bundleDishId);
    const parts = bundle.componentDishIds.map((id) => catalog.dishes.get(id));
    if (!dish || catalog.groupsByDish.get(dish.id)?.length || parts.length < 2 || !parts.every((part) => part?.kind === "item" && plain.has(part.id))) continue;
    const saving = parts.reduce((sum, part) => sum + dishPrice(part!, channel), 0) - dishPrice(dish, channel);
    if (saving > 0) out.push({ dishId: dish.id, way: "bundle", rank: BUNDLE_RANK, price: saving, detail: { kind: "bundle", componentDishIds: parts.map((p) => p!.id), componentNames: parts.map((p) => p!.name) } });
  }
  return out.sort((a, b) => b.price! - a.price!).map((c, index) => ({ ...c, rank: BUNDLE_RANK + index }));
}

/** ROB-05d: the nudge exists only when the merchant set both a threshold and a reward, the cart is under it, and the gap is under 30 percent of it. */
export function thresholdCandidates(threshold: { rupiah: number; reward: string } | null, subtotal: number): OfferCandidate[] {
  if (!threshold || !(threshold.rupiah > 0) || !threshold.reward) return [];
  const gap = threshold.rupiah - subtotal;
  if (subtotal <= 0 || gap <= 0 || gap * 100 >= threshold.rupiah * THRESHOLD_NEAR_PERCENT) return [];
  return [{ dishId: "", way: "threshold", rank: THRESHOLD_RANK, price: gap, detail: { kind: "threshold", reward: threshold.reward } }];
}

/** ROB-05e: the question itself. It is not a dish offer. */
export function questionCandidates(): OfferCandidate[] {
  return [{ dishId: "", way: "headcount", rank: QUESTION_RANK, price: 0, detail: { kind: "question" } }];
}

/**
 * ROB-05e: after the guest says how many people, the portions the cart lacks: the newest line grows by the missing count (at most 4,
 * never past 99). The server proposes; the cart changes only when the guest accepts. None when the cart already has a portion for each person.
 */
export function portionCandidates(catalog: PricedCatalog, lines: readonly CartLineInput[], people: number, channel: string): OfferCandidate[] {
  const items = lines.filter((line) => catalog.dishes.get(line.dishId)?.kind === "item");
  const line = items.at(-1);
  const unit = line ? lineUnitPrice(catalog, line, channel) : null;
  const missing = Math.min(people - items.reduce((sum, l) => sum + l.quantity, 0), MAX_PORTION_ADD);
  if (!line || unit === null || missing < 1 || line.quantity + missing > MAX_LINE_QUANTITY) return [];
  return [{ dishId: line.dishId, way: "headcount", rank: 0, price: unit * missing, detail: { kind: "portion", people, addQuantity: missing } }];
}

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

/** ROB-05f: dishes the verified guest has ordered before, favourite first. The caller reads them from the guest's own history; this only ranks them. */
export function favouriteCandidates(dishIds: readonly string[]): OfferCandidate[] {
  return dishIds.map((dishId, position) => ({ dishId, way: "favourite", rank: FAVOURITE_RANK + position }));
}

/** ROB-05f: dishes added to the menu since the verified guest began ordering, which they have not ordered, newest first. */
export function newDishCandidates(dishIds: readonly string[]): OfferCandidate[] {
  return dishIds.map((dishId, position) => ({ dishId, way: "newdish", rank: NEWDISH_RANK + position }));
}

/** Dishes the store's paid orders show are most ordered at this hour on this order type, most ordered first. */
export function contextCandidates(dishIds: readonly string[]): OfferCandidate[] {
  return dishIds.map((dishId, position) => ({ dishId, way: "context", rank: CONTEXT_RANK + position }));
}

export interface Offer {
  /** Null for the threshold nudge and the headcount question. */
  dishId: string | null;
  way: OfferWay;
  /** The dish's name; empty when there is no dish. */
  name: string;
  /** Integer rupiah from the database (see `OfferCandidate.price`). */
  price: number;
  detail?: OfferDetail;
}

/** Whether the dish can be sold to this guest right now: on the menu, sold here, available on the channel, in stock, on schedule. */
function sellable(ctx: OfferContext, dishId: string) {
  const dish = ctx.catalog.dishes.get(dishId);
  const excluded = dish?.categoryIds.some((id) => ctx.excludedCategoryIds.has(id));
  return dish && !excluded && dish.kind === "item" && !dish.openPrice && isDishAvailable(dish, ctx.channel) && ctx.onSchedule(dishId) ? dish : null;
}

/** Whether the candidate passes the hard rules for this turn. The question has no dish and is not a dish offer, so the cap does not count it. */
function eligible(c: OfferCandidate, ctx: OfferContext): boolean {
  if (!ctx.enabledWays.has(c.way) || (c.promo && !ctx.promoAllowed)) return false;
  const detail = c.detail;
  if (detail?.kind === "question") return !ctx.questionAsked;
  if (ctx.shown.length >= OFFERS_PER_CONVERSATION) return false;
  if (detail?.kind === "threshold") return !ctx.shown.includes("threshold");
  // An upsize or a portion changes a line already in the cart; every other offer adds a dish that is not there.
  const changesLine = detail?.kind === "upsize" || detail?.kind === "portion";
  // A plain dish is shown once; a change to a line is shown once per way and dish, so a size step does not hide the portions of the same dish.
  const seen = changesLine ? shownKey(c.way, c.dishId) : c.dishId;
  if (ctx.cartDishIds.has(c.dishId) !== changesLine || ctx.shown.includes(seen) || !sellable(ctx, c.dishId)) return false;
  // The step up must itself be on sale now.
  if (detail?.kind !== "upsize") return true;
  const step = ctx.catalog.dishes.get(detail.optionDishId);
  return Boolean(step && isDishAvailable(step, ctx.channel));
}

/** The offer to make in this turn, or null. At most one. */
export function chooseOffer(candidates: readonly OfferCandidate[], ctx: OfferContext): Offer | null {
  if (ctx.closed || ctx.offeredThisTurn || ctx.page === "checkout") return null;
  const allowed = candidates.filter((c) => eligible(c, ctx)).sort((a, b) => a.rank - b.rank);
  const chosen = allowed.find((c) => c.dishId === ctx.pick) ?? allowed[0];
  if (!chosen) return null;
  const dish = chosen.dishId ? sellable(ctx, chosen.dishId) : null;
  if (chosen.dishId && !dish) return null;
  return {
    dishId: dish?.id ?? null,
    way: chosen.way,
    name: dish?.name ?? "",
    price: chosen.price ?? (dish ? dishPrice(dish, ctx.channel) : 0),
    ...(chosen.detail ? { detail: chosen.detail } : {}),
  };
}

export type OfferTone = "santai" | "formal" | "english";

const SKIP: Record<OfferTone, string> = { santai: "Kalau tidak, lanjut saja.", formal: "Jika tidak, abaikan saja.", english: "If not, just carry on." };

/** The ask of an offer, fixed per tone: only the dish's name and the rupiah from the database (and the merchant's own reward text). No claim about ingredients, health or halal. */
function offerAsk(tone: OfferTone, offer: Pick<Offer, "name" | "price" | "detail"> & { way?: OfferWay }): string {
  const price = waRupiah(offer.price);
  const { name, detail } = offer;
  // The guest's own history, said only as "often ordered" (never a count or a date), and a dish new on the menu. No claim about taste.
  if (offer.way === "favourite") {
    if (tone === "formal") return `Anda sering memesan ${name} (${price}). Apakah ingin menambahkannya?`;
    if (tone === "english") return `You often order ${name} (${price}). Add it?`;
    return `Kakak sering pesan ${name} (${price}). Tambah lagi, Kak?`;
  }
  if (offer.way === "newdish") {
    if (tone === "formal") return `Menu baru: ${name} (${price}). Apakah Anda ingin mencobanya?`;
    if (tone === "english") return `New on the menu: ${name} (${price}). Want to try it?`;
    return `Ada menu baru: ${name} (${price}). Mau coba, Kak?`;
  }
  if (detail?.kind === "question") return tone === "english" ? "How many people is this for?" : "Untuk berapa orang?";
  if (detail?.kind === "threshold") {
    if (tone === "formal") return `Tambahkan ${price} lagi untuk mendapatkan ${detail.reward}.`;
    if (tone === "english") return `Add ${price} more to get ${detail.reward}.`;
    return `Tambah ${price} lagi, dapat ${detail.reward}, Kak.`;
  }
  if (detail?.kind === "upsize") {
    if (tone === "formal") return `Apakah Anda ingin menaikkan ${name} ke ${detail.optionName}? Selisihnya ${price} per item.`;
    if (tone === "english") return `Go up to ${detail.optionName} for ${name}? It is ${price} more per item.`;
    return `Naik ke ${detail.optionName} untuk ${name}, Kak? Selisihnya ${price} per item.`;
  }
  if (detail?.kind === "bundle") {
    const list = detail.componentNames.length > 1 ? `${detail.componentNames.slice(0, -1).join(", ")} ${tone === "english" ? "and" : "dan"} ${detail.componentNames.at(-1)}` : (detail.componentNames[0] ?? "");
    if (tone === "formal") return `Apakah Anda ingin mengganti ${list} dengan ${name}? Anda hemat ${price}.`;
    if (tone === "english") return `Swap ${list} for ${name}? You save ${price}.`;
    return `Ganti ${list} jadi ${name}, Kak? Hemat ${price}.`;
  }
  if (detail?.kind === "portion") {
    const { people, addQuantity } = detail;
    if (tone === "formal") return `Untuk ${people} orang, apakah Anda ingin menambah ${addQuantity} ${name} lagi (${price})?`;
    if (tone === "english") return `For ${people} people, add ${addQuantity} more ${name} (${price})?`;
    return `Untuk ${people} orang, tambah ${addQuantity} ${name} lagi (${price}), Kak?`;
  }
  if (tone === "formal") return `Apakah Anda ingin menambahkan ${name} (${price})?`;
  if (tone === "english") return `Want to add ${name} (${price})?`;
  return `Sekalian ${name} (${price}), Kak?`;
}

/** The wording of an offer in the web chat: the ask, then the line that lets the guest pass. The headcount question has no pass line. */
export function offerText(tone: OfferTone, offer: Pick<Offer, "name" | "price" | "detail"> & { way?: OfferWay }): string {
  const ask = offerAsk(tone, offer);
  return offer.detail?.kind === "question" ? ask : `${ask} ${SKIP[tone]}`;
}

const WA_REPLY: Record<OfferTone, string> = { santai: "Balas *YA* kalau mau, atau *TIDAK*.", formal: "Jika berkenan, balas *YA*. Jika tidak, balas *TIDAK*.", english: "Reply *YA* if you want it, or *TIDAK*." };

/**
 * The wording of an offer on WhatsApp (ROB-05g): the same ask, then the words the guest answers with, as there is no button. A dish, a size step
 * or a package ends with YA or TIDAK; the threshold nudge asks for nothing and keeps its pass line. WhatsApp has no headcount question.
 */
export function waOfferText(tone: OfferTone, offer: Pick<Offer, "name" | "price" | "detail"> & { way?: OfferWay }): string {
  return offer.detail?.kind === "threshold" ? offerText(tone, offer) : `${offerAsk(tone, offer)} ${WA_REPLY[tone]}`;
}
