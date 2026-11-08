import "server-only";
import { createHmac, randomUUID } from "node:crypto";
import { sql, type Kysely } from "kysely";
import { loadCatalog } from "@/server/counter/catalog";
import type { DB } from "@/server/db/types";
import { unsubscribeSecret } from "@/server/crm/unsubscribe-token";
import { listPairingRules, loadStoreSchedules } from "@/server/menu/highlights";
import { localClock, rangesContain } from "@/server/stores/hours";
import { shownKey, type OfferAction } from "@/lib/ordering/kak-servi-offer";
import { assignArm, splitActive, waysForArm, type Arm, type Assignment } from "./arms";
import {
  MAX_LINE_QUANTITY,
  OFFERS_PER_CONVERSATION,
  bundleCandidates,
  hasRepeatedPick,
  cartSubtotal,
  chooseOffer,
  complementCandidates,
  contextCandidates,
  enabledWays,
  favouriteCandidates,
  newDishCandidates,
  offerText,
  waOfferText,
  portionCandidates,
  questionCandidates,
  thresholdCandidates,
  togetherCandidates,
  upsizeCandidates,
  type CartLineInput,
  type Offer,
  type OfferCandidate,
  type OfferTone,
  type OfferWay,
} from "./offers";
import { listBundles, type Bundle } from "./bundles";
import { guestDishes } from "./guest-history";
import { getExcludedCategoryIds, getRobotSettings, isWebEnabled, type RobotSettings } from "./settings";

/**
 * The offer engine at work for the web chat (ROB-05a, ADR-107). It reads the settings, builds the candidates from the
 * database, lets `chooseOffer` apply the hard rules, and logs what it showed. The guest's browser says what is in the
 * cart and what the chat has already done; it can only make the engine offer less (a stop or a "tidak pas"), never more.
 * Every query is scoped by `merchant_id` and, where the data is the store's, `store_id`. No model is called.
 */

export const CONTEXT_DAYS = 90;
const CONTEXT_MIN_ORDERS = 5;
const CONTEXT_HOUR_SPREAD = 1;
export const MAX_CART_DISHES = 50;
export const MAX_LINE_OPTIONS = 20;
const SESSION_MS = 24 * 60 * 60 * 1000;

export type LogEvent = "shown" | "accepted" | "declined" | "not_fit";

export interface OfferRequest {
  merchantId: string;
  storeId: string;
  channel: "dine_in" | "takeaway";
  /** Where the guest is: the web chat (the default) or the WhatsApp order chat (ROB-05g). Decides the switch that must be on, the log's channel and the subject's hash. */
  via?: "web" | "wa";
  /** The anonymous session cookie, or on WhatsApp the guest's number; only a keyed hash of it is stored. */
  sessionId: string;
  /** Dishes in the cart, including the one just added. */
  cartDishIds: readonly string[];
  /** The cart's lines with the options picked and the quantity, for the ways that read them (size step, threshold, portions). Without them those ways do not run. Ids the catalog does not know are dropped. */
  cartLines?: readonly CartLineInput[];
  /** A hint from the browser: dishes the chat says it offered. The server joins it with its own log, so it can only make the engine offer less. */
  shown: readonly string[];
  /** The guest said no, or that is all. */
  stopped: boolean;
  /** A hint from the browser, joined with the "tidak pas" the log holds for the session. */
  notFit: readonly OfferWay[];
  lang: "id" | "en";
  /**
   * Asks the server who the guest is when, and only when, a way that reads order history may run: the member whose number a code proved, or null
   * (`verifiedCustomerOfSession`, `verifiedCustomerOfPhone`). Never from the browser. Without it the favourite and new-dish ways do not run.
   */
  verifiedCustomer?: () => Promise<string | null>;
  /** The tone to write in, when the caller knows it: the WhatsApp chat's own, which can be English. Without it the language and the merchant's tone decide. */
  tone?: OfferTone;
  now?: Date;
}

export interface ShownOffer {
  offerId: string;
  /** Null for the threshold nudge and the headcount question. */
  dishId: string | null;
  way: OfferWay;
  name: string;
  /** Integer rupiah from the database. */
  priceRupiah: number;
  text: string;
  /** Only "together" has data behind a reason line; every other way says nothing (ROB-08 R5). */
  reason: "together" | null;
  /** What the card does besides adding the dish; absent for a plain dish offer. */
  action?: OfferAction;
}

/** Only the automated tests may log without the secret; any other environment would hash with a key anyone can read in the repository. */
const TEST_KEY = "servana-test-offer-log-key-not-for-production";

/** The anonymous subject in the log: a keyed hash, never the raw session id or number. Null when `CRM_UNSUBSCRIBE_SECRET` is missing or short (outside tests): nothing is then logged, and nothing is offered. */
export function subjectHash(channel: "web" | "wa", merchantId: string, subject: string, env: Record<string, string | undefined> = process.env): string | null {
  const key = unsubscribeSecret(env) ?? (env.NODE_ENV === "test" ? TEST_KEY : null);
  return key ? createHmac("sha256", key).update(`robot-offer.v1.${channel}.${merchantId}.${subject}`).digest("hex") : null;
}

/**
 * What the log already holds for this session within the cookie's lifetime (one day): what was shown (the dish, or the way for
 * an offer with no dish; the headcount question is apart), whether the question was asked, and the ways marked "tidak pas".
 * The server's own record, which the browser's list cannot shrink.
 */
async function sessionHistory(db: Kysely<DB>, merchantId: string, storeId: string, subject: string, now: Date): Promise<{ shown: string[]; questionAsked: boolean; notFit: OfferWay[]; declined: boolean }> {
  const rows = await db
    .selectFrom("robot_offer_log")
    .select(["event", "dish_id", "way"])
    .where("merchant_id", "=", merchantId)
    .where("store_id", "=", storeId)
    .where("subject_hash", "=", subject)
    .where("created_at", ">", new Date(now.getTime() - SESSION_MS))
    .where("event", "in", ["shown", "not_fit", "declined"])
    .execute();
  const shownRows = rows.filter((r) => r.event === "shown");
  const isQuestion = (r: { way: string; dish_id: string | null }) => r.way === "headcount" && r.dish_id === null;
  return {
    shown: [...new Set(shownRows.filter((r) => !isQuestion(r)).map((r) => shownKey(r.way, r.dish_id)))],
    questionAsked: shownRows.some(isQuestion),
    notFit: [...new Set(rows.filter((r) => r.event === "not_fit").map((r) => r.way as OfferWay))],
    declined: rows.some((r) => r.event === "declined"),
  };
}

/** Dishes the merchant's paid orders (180 days, already counted) show with the cart's dishes, strongest first. */
async function togetherPairs(db: Kysely<DB>, merchantId: string, cartDishIds: readonly string[]): Promise<string[]> {
  if (cartDishIds.length === 0) return [];
  const rows = await db
    .selectFrom("crm_item_affinities")
    .select(["related_dish_id", "confidence", "pair_count"])
    .where("merchant_id", "=", merchantId)
    .where("dish_id", "in", cartDishIds)
    .where("lift", ">", "1")
    .orderBy("confidence", "desc")
    .orderBy("pair_count", "desc")
    .orderBy("related_dish_id")
    .execute();
  return [...new Set(rows.map((r) => r.related_dish_id))];
}

/** The dishes the store's paid, non-test orders of this order type most often hold at about this hour of the day, in the store's time zone. */
async function dishesAtThisHour(db: Kysely<DB>, merchantId: string, storeId: string, orderType: string, timezone: string, now: Date): Promise<string[]> {
  const hour = Number(new Intl.DateTimeFormat("en-GB", { timeZone: timezone, hour: "2-digit", hourCycle: "h23" }).format(now));
  const since = new Date(now.getTime() - CONTEXT_DAYS * 86_400_000);
  const paidHour = sql<number>`extract(hour FROM o.paid_at AT TIME ZONE ${timezone})`;
  const rows = await db
    .selectFrom("orders as o")
    .innerJoin("order_items as i", (join) => join.onRef("i.order_id", "=", "o.id").on("i.depth", "=", 0).on("i.voided_at", "is", null))
    .select("i.dish_id")
    .where("o.merchant_id", "=", merchantId)
    .where("o.store_id", "=", storeId)
    .where("o.channel", "=", orderType)
    .where("o.is_test", "=", false)
    .where("o.payment_status", "=", "paid")
    .where("o.cancelled_at", "is", null)
    .where("o.paid_at", ">", since)
    // Distance on the 24-hour clock, so 23:30 and 00:15 are close.
    .where(sql<boolean>`least(abs(${paidHour} - ${hour}), 24 - abs(${paidHour} - ${hour})) <= ${CONTEXT_HOUR_SPREAD}`)
    .groupBy("i.dish_id")
    .having(sql<boolean>`count(DISTINCT o.id) >= ${CONTEXT_MIN_ORDERS}`)
    .orderBy(sql`count(DISTINCT o.id)`, "desc")
    .orderBy("i.dish_id")
    .execute();
  return rows.map((r) => r.dish_id);
}

async function toneFor(db: Kysely<DB>, merchantId: string, lang: "id" | "en"): Promise<OfferTone> {
  if (lang === "en") return "english";
  const row = await db.selectFrom("wa_order_settings").select("tone").where("merchant_id", "=", merchantId).executeTakeFirst();
  return row?.tone === "formal" ? "formal" : "santai";
}

interface Prepared {
  subject: string;
  via: "web" | "wa";
  arm: Arm | null;
  settings: RobotSettings;
  armWays: ReadonlySet<OfferWay>;
  shown: string[];
  questionAsked: boolean;
  catalog: Awaited<ReturnType<typeof loadCatalog>>;
  lines: CartLineInput[];
  cartDishIds: Set<string>;
  timezone: string;
  excluded: string[];
  rules: Awaited<ReturnType<typeof listPairingRules>>;
  bundles: Bundle[];
  schedules: Awaited<ReturnType<typeof loadStoreSchedules>>;
}

/**
 * Everything both entry points need: the session's subject, its arm, the ways that may run, the catalog and the cart as the
 * server reads it. Returns null when nothing may be offered. `skip` is the caller's own cheap exit, given what the log holds
 * and the ways left, before the catalog is loaded.
 */
async function prepare(db: Kysely<DB>, req: OfferRequest, skip: (history: { shown: string[]; questionAsked: boolean }, ways: ReadonlySet<OfferWay>) => boolean): Promise<Prepared | null> {
  const now = req.now ?? new Date();
  const { merchantId, storeId } = req;
  const via = req.via ?? "web";
  const subject = subjectHash(via, merchantId, req.sessionId);
  // Without the secret nothing can be logged, so nothing is offered.
  if (!subject) return null;
  const settings = await getRobotSettings(db, merchantId);
  // The cap and the "tidak pas" come from the log; what the browser sent only adds to them.
  const history = await sessionHistory(db, merchantId, storeId, subject, now);
  const shown = [...new Set([...history.shown, ...req.shown])];
  // WhatsApp has no headcount question: its answer is a bare number, which that chat reads for its own questions. A guest who said TIDAK is not offered more (the web chat keeps that in the browser).
  const ways = enabledWays(settings.offerLevel, settings.waysOff, [...new Set([...history.notFit, ...req.notFit])]);
  if (via === "wa") ways.delete("headcount");
  const stopped = req.stopped || (via === "wa" && history.declined);
  // The cheap exits come first: a level of "off", a stop, the caller's own, or a chat that is off cost no further query.
  if (stopped || ways.size === 0 || skip({ shown, questionAsked: history.questionAsked }, ways) || !(via === "wa" ? settings.waEnabled : await isWebEnabled(db, merchantId, storeId))) return null;
  // The random split (ROB-06a): assigned once, here if the arm route (web) or the order summary (WhatsApp) has not done it. Control sees nothing; core only the supplementary ways. The guest has no say.
  const arm: Arm | null = splitActive(settings.offerLevel, settings.arms) ? (await assignArm(db, { merchantId, channel: via, subjectHash: subject, weights: settings.arms, now })).arm : null;
  if (arm === "control") return null;
  const armWays = arm ? waysForArm(arm, ways) : ways;
  if (armWays.size === 0) return null;

  const [catalog, excluded, rules, bundles, schedules, store] = await Promise.all([
    loadCatalog(db, merchantId, storeId),
    getExcludedCategoryIds(db, merchantId),
    armWays.has("complement") ? listPairingRules(db, merchantId) : Promise.resolve([]),
    armWays.has("bundle") ? listBundles(db, merchantId) : Promise.resolve([]),
    loadStoreSchedules(db, merchantId, storeId),
    db.selectFrom("stores").select("timezone").where("id", "=", storeId).where("merchant_id", "=", merchantId).executeTakeFirst(),
  ]);
  if (!store) return null;
  // Only dishes of this merchant count; an id from the browser that is not in the catalog is dropped here.
  const lines = (req.cartLines ?? [])
    .slice(0, MAX_CART_DISHES)
    .filter((line) => catalog.dishes.has(line.dishId) && !hasRepeatedPick(line))
    .map((line) => ({ dishId: line.dishId, options: line.options.slice(0, MAX_LINE_OPTIONS), noted: line.noted, quantity: Math.min(Math.max(Math.trunc(line.quantity) || 1, 1), MAX_LINE_QUANTITY) }));
  const cartDishIds = new Set([...new Set([...req.cartDishIds, ...lines.map((l) => l.dishId)])].slice(0, MAX_CART_DISHES).filter((id) => catalog.dishes.has(id)));
  return { subject, via, arm, settings, armWays, shown, questionAsked: history.questionAsked, catalog, lines, cartDishIds, timezone: store.timezone, excluded, rules, bundles, schedules };
}

/** The hard-rule context for `chooseOffer`, with the schedule as at placement: some category of the dish must be on schedule, and the dish itself. */
function contextOf(req: OfferRequest, p: Prepared, now: Date) {
  const clock = localClock(now, p.timezone);
  const open = (ranges: Parameters<typeof rangesContain>[0] | undefined) => !ranges?.length || rangesContain(ranges, clock);
  return {
    catalog: p.catalog,
    channel: req.channel,
    cartDishIds: p.cartDishIds,
    shown: p.shown,
    questionAsked: p.questionAsked,
    offeredThisTurn: false,
    closed: req.stopped,
    page: "chat" as const,
    promoAllowed: false,
    enabledWays: p.armWays,
    excludedCategoryIds: new Set(p.excluded),
    onSchedule: (dishId: string) => {
      const dish = p.catalog.dishes.get(dishId);
      return Boolean(dish?.categoryIds.some((id) => open(p.schedules.categories.get(id))) && open(p.schedules.dishes.get(dishId)));
    },
  };
}

function actionOf(detail: Offer["detail"]): OfferAction | undefined {
  if (detail?.kind === "upsize") return { kind: "upsize", groupId: detail.groupId, fromOptionId: detail.fromOptionId, optionId: detail.optionId, optionName: detail.optionName };
  if (detail?.kind === "bundle") return { kind: "bundle", componentDishIds: detail.componentDishIds };
  if (detail?.kind === "portion") return { kind: "portion", addQuantity: detail.addQuantity };
  if (detail?.kind === "threshold") return { kind: "nudge" };
  return detail?.kind === "question" ? { kind: "question" } : undefined;
}

/** Logs the offer as shown and builds what the chat receives: the fixed template of the tone, the figures from the database. */
async function show(db: Kysely<DB>, req: OfferRequest, p: Prepared, offer: Offer, now: Date): Promise<ShownOffer> {
  const offerId = randomUUID();
  await db
    .insertInto("robot_offer_log")
    .values({
      offer_id: offerId,
      merchant_id: req.merchantId,
      store_id: req.storeId,
      way: offer.way,
      dish_id: offer.dishId,
      channel: p.via,
      subject_hash: p.subject,
      event: "shown",
      price_rupiah: offer.price,
      arm: p.arm,
      created_at: now,
    })
    .execute();
  const action = actionOf(offer.detail);
  return {
    offerId,
    dishId: offer.dishId,
    way: offer.way,
    name: offer.name,
    priceRupiah: offer.price,
    text: (p.via === "wa" ? waOfferText : offerText)(req.tone ?? (await toneFor(db, req.merchantId, req.lang)), offer),
    reason: offer.way === "together" ? "together" : null,
    ...(action ? { action } : {}),
  };
}

/** ROB-05f: the guest's favourites and the dishes new to them, only for a guest whose number a code proved; nothing is read for anyone else. */
async function historyCandidates(db: Kysely<DB>, req: OfferRequest, ways: ReadonlySet<OfferWay>, now: Date): Promise<OfferCandidate[]> {
  const wantFavourites = ways.has("favourite");
  const wantNew = ways.has("newdish");
  const customerId = (wantFavourites || wantNew) && req.verifiedCustomer ? await req.verifiedCustomer() : null;
  if (!customerId) return [];
  const dishes = await guestDishes(db, { merchantId: req.merchantId, storeId: req.storeId, customerId, now, wantFavourites, wantNew });
  return [...favouriteCandidates(dishes.favourites), ...newDishCandidates(dishes.newDishes)];
}

/** The one offer for the web chat after the guest added something, or null. Logs the offer as shown. */
export async function offerForWeb(db: Kysely<DB>, req: OfferRequest): Promise<ShownOffer | null> {
  const now = req.now ?? new Date();
  const { merchantId, storeId } = req;
  // At the cap only the headcount question may still come, and only once.
  const p = await prepare(db, req, (h, ways) => h.shown.length >= OFFERS_PER_CONVERSATION && (h.questionAsked || !ways.has("headcount")));
  if (!p) return null;
  const { armWays } = p;
  const candidates: OfferCandidate[] = [
    ...(armWays.has("complement") ? complementCandidates(p.rules, p.catalog, p.cartDishIds) : []),
    ...(armWays.has("together") ? togetherCandidates(await togetherPairs(db, merchantId, [...p.cartDishIds])) : []),
    ...(armWays.has("context") ? contextCandidates(await dishesAtThisHour(db, merchantId, storeId, req.channel, p.timezone, now)) : []),
    ...(armWays.has("bundle") ? bundleCandidates(p.bundles, p.catalog, p.lines, req.channel) : []),
    ...(armWays.has("upsize") ? upsizeCandidates(p.catalog, p.lines, req.channel) : []),
    ...(armWays.has("threshold") ? thresholdCandidates(p.settings.threshold, cartSubtotal(p.catalog, p.lines, req.channel)) : []),
    ...(await historyCandidates(db, req, armWays, now)),
    ...(armWays.has("headcount") && p.cartDishIds.size > 0 ? questionCandidates() : []),
  ];
  // WhatsApp adds a plain portion: a dish that asks for a choice is left to the menu, as the web chat opens its sheet for it.
  const needsChoice = (dishId: string) => p.catalog.groupsByDish.get(dishId)?.some((group) => group.minSelect > 0) === true;
  const offer = chooseOffer(p.via === "wa" ? candidates.filter((c) => c.detail || !needsChoice(c.dishId)) : candidates, contextOf(req, p, now));
  return offer ? show(db, req, p, offer, now) : null;
}

/** The one offer under a WhatsApp order summary, or null (ROB-05g). Same engine and rules as the web chat, with the guest's number in place of the session. Logs the offer as shown. */
export function offerForWa(db: Kysely<DB>, req: Omit<OfferRequest, "via" | "shown" | "stopped" | "notFit">): Promise<ShownOffer | null> {
  return offerForWeb(db, { ...req, via: "wa", shown: [], stopped: false, notFit: [] });
}

/**
 * The guest answered "Untuk berapa orang?" (ROB-05e). The answer is logged once on the question's own row; the cart is not touched.
 * The follow-up is the portions the cart lacks for that many people, as an offer under the same hard rules and the cap of two, or null.
 */
export async function answerHeadcount(db: Kysely<DB>, req: OfferRequest & { offerId: string; people: number }): Promise<ShownOffer | null> {
  const now = req.now ?? new Date();
  const subject = subjectHash("web", req.merchantId, req.sessionId);
  if (!subject || !Number.isInteger(req.people) || req.people < 1 || req.people > 5) return null;
  const question = await db
    .selectFrom("robot_offer_log")
    .select("subject_hash")
    .where("merchant_id", "=", req.merchantId)
    .where("store_id", "=", req.storeId)
    .where("offer_id", "=", req.offerId)
    .where("event", "=", "shown")
    .where("way", "=", "headcount")
    .where("dish_id", "is", null)
    .executeTakeFirst();
  if (!question || question.subject_hash !== subject) return null;
  const first = await db
    .insertInto("robot_offer_log")
    .values({ offer_id: req.offerId, merchant_id: req.merchantId, store_id: req.storeId, way: "headcount", dish_id: null, channel: "web", subject_hash: subject, event: "accepted", price_rupiah: 0, answer: req.people, created_at: now })
    .onConflict((oc) => oc.columns(["offer_id", "event"]).doNothing())
    .returning("id")
    .executeTakeFirst();
  // Answering twice changes nothing and offers nothing more.
  if (!first) return null;
  const p = await prepare(db, req, (h) => h.shown.length >= OFFERS_PER_CONVERSATION);
  if (!p) return null;
  const offer = chooseOffer(portionCandidates(p.catalog, p.lines, req.people, req.channel), contextOf(req, p, now));
  return offer ? show(db, req, p, offer, now) : null;
}

/**
 * The arm of a web session for the page (ROB-06a): whether the split is in force, and if so the session's arm and the
 * id of its assignment (which the order carries so its value counts for the arm). Assigns on the first call.
 */
export async function armForWeb(db: Kysely<DB>, input: { merchantId: string; storeId: string; sessionId: string; now?: Date }): Promise<{ split: false } | { split: true; arm: Arm; assignmentId: string }> {
  const subject = subjectHash("web", input.merchantId, input.sessionId);
  const settings = await getRobotSettings(db, input.merchantId);
  if (!subject || !splitActive(settings.offerLevel, settings.arms) || !(await isWebEnabled(db, input.merchantId, input.storeId))) return { split: false };
  const assignment = await assignArm(db, { merchantId: input.merchantId, channel: "web", subjectHash: subject, weights: settings.arms, now: input.now });
  return { split: true, arm: assignment.arm, assignmentId: assignment.id };
}

/**
 * The arm of a WhatsApp number (ROB-05g): the same split as the web, drawn once from the keyed hash of the number and written down. Null while Kak Servi is
 * off on WhatsApp for the merchant or no split is in force, in which case nothing is assigned and the order is not stamped. Assigns on the first call.
 */
export async function armForWa(db: Kysely<DB>, input: { merchantId: string; peer: string; now?: Date }): Promise<Assignment | null> {
  const subject = subjectHash("wa", input.merchantId, input.peer);
  const settings = await getRobotSettings(db, input.merchantId);
  if (!subject || !settings.waEnabled || !splitActive(settings.offerLevel, settings.arms)) return null;
  return assignArm(db, { merchantId: input.merchantId, channel: "wa", subjectHash: subject, weights: settings.arms, now: input.now });
}

/** Logs what the guest did with an offer the same session was shown. Returns false for an offer that is not this session's; repeating an event changes nothing. */
export async function recordOfferEvent(
  db: Kysely<DB>,
  input: { merchantId: string; storeId: string; sessionId: string; offerId: string; event: Exclude<LogEvent, "shown">; via?: "web" | "wa"; now?: Date },
): Promise<boolean> {
  const via = input.via ?? "web";
  const subject = subjectHash(via, input.merchantId, input.sessionId);
  if (!subject) return false;
  const shown = await db
    .selectFrom("robot_offer_log")
    .select(["way", "dish_id", "price_rupiah", "subject_hash"])
    .where("merchant_id", "=", input.merchantId)
    .where("store_id", "=", input.storeId)
    .where("offer_id", "=", input.offerId)
    .where("event", "=", "shown")
    .executeTakeFirst();
  if (!shown || shown.subject_hash !== subject) return false;
  await db
    .insertInto("robot_offer_log")
    .values({
      offer_id: input.offerId,
      merchant_id: input.merchantId,
      store_id: input.storeId,
      way: shown.way,
      dish_id: shown.dish_id,
      channel: via,
      subject_hash: shown.subject_hash,
      event: input.event,
      price_rupiah: shown.price_rupiah,
      created_at: input.now ?? new Date(),
    })
    .onConflict((oc) => oc.columns(["offer_id", "event"]).doNothing())
    .execute();
  return true;
}
