import "server-only";
import { createHmac, randomUUID } from "node:crypto";
import { sql, type Kysely } from "kysely";
import { loadCatalog } from "@/server/counter/catalog";
import type { DB } from "@/server/db/types";
import { unsubscribeSecret } from "@/server/crm/unsubscribe-token";
import { listPairingRules, loadStoreSchedules } from "@/server/menu/highlights";
import { localClock, rangesContain } from "@/server/stores/hours";
import { assignArm, splitActive, waysForArm, type Arm } from "./arms";
import { OFFERS_PER_CONVERSATION, chooseOffer, complementCandidates, contextCandidates, enabledWays, offerText, togetherCandidates, type OfferCandidate, type OfferTone, type OfferWay } from "./offers";
import { getExcludedCategoryIds, getRobotSettings, isWebEnabled } from "./settings";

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
const SESSION_MS = 24 * 60 * 60 * 1000;

export type LogEvent = "shown" | "accepted" | "declined" | "not_fit";

export interface OfferRequest {
  merchantId: string;
  storeId: string;
  channel: "dine_in" | "takeaway";
  /** The anonymous session cookie; only a keyed hash of it is stored. */
  sessionId: string;
  /** Dishes in the cart, including the one just added. */
  cartDishIds: readonly string[];
  /** A hint from the browser: dishes the chat says it offered. The server joins it with its own log, so it can only make the engine offer less. */
  shown: readonly string[];
  /** The guest said no, or that is all. */
  stopped: boolean;
  /** A hint from the browser, joined with the "tidak pas" the log holds for the session. */
  notFit: readonly OfferWay[];
  lang: "id" | "en";
  now?: Date;
}

export interface ShownOffer {
  offerId: string;
  dishId: string;
  way: OfferWay;
  name: string;
  /** Integer rupiah from the database. */
  priceRupiah: number;
  text: string;
  /** Only "together" has data behind a reason line; every other way says nothing (ROB-08 R5). */
  reason: "together" | null;
}

/** Only the automated tests may log without the secret; any other environment would hash with a key anyone can read in the repository. */
const TEST_KEY = "servana-test-offer-log-key-not-for-production";

/** The anonymous subject in the log: a keyed hash, never the raw session id or number. Null when `CRM_UNSUBSCRIBE_SECRET` is missing or short (outside tests): nothing is then logged, and nothing is offered. */
export function subjectHash(channel: "web" | "wa", merchantId: string, subject: string, env: Record<string, string | undefined> = process.env): string | null {
  const key = unsubscribeSecret(env) ?? (env.NODE_ENV === "test" ? TEST_KEY : null);
  return key ? createHmac("sha256", key).update(`robot-offer.v1.${channel}.${merchantId}.${subject}`).digest("hex") : null;
}

/** What the log already holds for this session within the cookie's lifetime (one day): the dishes shown and the ways marked "tidak pas". The server's own record, which the browser's list cannot shrink. */
async function sessionHistory(db: Kysely<DB>, merchantId: string, storeId: string, subject: string, now: Date): Promise<{ shown: string[]; notFit: OfferWay[] }> {
  const rows = await db
    .selectFrom("robot_offer_log")
    .select(["event", "dish_id", "way"])
    .where("merchant_id", "=", merchantId)
    .where("store_id", "=", storeId)
    .where("subject_hash", "=", subject)
    .where("created_at", ">", new Date(now.getTime() - SESSION_MS))
    .where("event", "in", ["shown", "not_fit"])
    .execute();
  return {
    shown: [...new Set(rows.filter((r) => r.event === "shown").map((r) => r.dish_id))],
    notFit: [...new Set(rows.filter((r) => r.event === "not_fit").map((r) => r.way as OfferWay))],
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

/** The one offer for the web chat after the guest added something, or null. Logs the offer as shown. */
export async function offerForWeb(db: Kysely<DB>, req: OfferRequest): Promise<ShownOffer | null> {
  const now = req.now ?? new Date();
  const { merchantId, storeId } = req;
  const subject = subjectHash("web", merchantId, req.sessionId);
  // Without the secret nothing can be logged, so nothing is offered.
  if (!subject) return null;
  const settings = await getRobotSettings(db, merchantId);
  // The cap and the "tidak pas" come from the log; what the browser sent only adds to them.
  const history = await sessionHistory(db, merchantId, storeId, subject, now);
  const shown = [...new Set([...history.shown, ...req.shown])];
  const ways = enabledWays(settings.offerLevel, settings.waysOff, [...new Set([...history.notFit, ...req.notFit])]);
  // The cheap exits come first: a level of "off", a stop, the cap, or a branch whose chat is off cost no further query.
  if (req.stopped || shown.length >= OFFERS_PER_CONVERSATION || ways.size === 0 || !(await isWebEnabled(db, merchantId, storeId))) return null;
  // The random split (ROB-06a): assigned once, here if the arm route has not done it. Control sees nothing; core only the supplementary ways. The browser has no say.
  const arm: Arm | null = splitActive(settings.offerLevel, settings.arms) ? (await assignArm(db, { merchantId, channel: "web", subjectHash: subject, weights: settings.arms, now })).arm : null;
  if (arm === "control") return null;
  const armWays = arm ? waysForArm(arm, ways) : ways;
  if (armWays.size === 0) return null;

  const [catalog, excluded, rules, schedules, store] = await Promise.all([
    loadCatalog(db, merchantId, storeId),
    getExcludedCategoryIds(db, merchantId),
    armWays.has("complement") ? listPairingRules(db, merchantId) : Promise.resolve([]),
    loadStoreSchedules(db, merchantId, storeId),
    db.selectFrom("stores").select("timezone").where("id", "=", storeId).where("merchant_id", "=", merchantId).executeTakeFirst(),
  ]);
  if (!store) return null;
  // Only dishes of this merchant count; an id from the browser that is not in the catalog is dropped here.
  const cartDishIds = new Set([...new Set(req.cartDishIds)].slice(0, MAX_CART_DISHES).filter((id) => catalog.dishes.has(id)));
  const candidates: OfferCandidate[] = [
    ...(armWays.has("complement") ? complementCandidates(rules, catalog, cartDishIds) : []),
    ...(armWays.has("together") ? togetherCandidates(await togetherPairs(db, merchantId, [...cartDishIds])) : []),
    ...(armWays.has("context") ? contextCandidates(await dishesAtThisHour(db, merchantId, storeId, req.channel, store.timezone, now)) : []),
  ];
  const clock = localClock(now, store.timezone);
  const open = (ranges: Parameters<typeof rangesContain>[0] | undefined) => !ranges?.length || rangesContain(ranges, clock);
  const offer = chooseOffer(candidates, {
    catalog,
    channel: req.channel,
    cartDishIds,
    shown,
    offeredThisTurn: false,
    closed: req.stopped,
    page: "chat",
    promoAllowed: false,
    enabledWays: armWays,
    excludedCategoryIds: new Set(excluded),
    // As at placement: some category of the dish must be on schedule, and the dish itself.
    onSchedule: (dishId) => {
      const dish = catalog.dishes.get(dishId);
      return Boolean(dish?.categoryIds.some((id) => open(schedules.categories.get(id))) && open(schedules.dishes.get(dishId)));
    },
  });
  if (!offer) return null;
  const offerId = randomUUID();
  await db
    .insertInto("robot_offer_log")
    .values({
      offer_id: offerId,
      merchant_id: merchantId,
      store_id: storeId,
      way: offer.way,
      dish_id: offer.dishId,
      channel: "web",
      subject_hash: subject,
      event: "shown",
      price_rupiah: offer.price,
      arm,
      created_at: now,
    })
    .execute();
  return {
    offerId,
    dishId: offer.dishId,
    way: offer.way,
    name: offer.name,
    priceRupiah: offer.price,
    text: offerText(await toneFor(db, merchantId, req.lang), offer),
    reason: offer.way === "together" ? "together" : null,
  };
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

/** Logs what the guest did with an offer the same session was shown. Returns false for an offer that is not this session's; repeating an event changes nothing. */
export async function recordOfferEvent(
  db: Kysely<DB>,
  input: { merchantId: string; storeId: string; sessionId: string; offerId: string; event: Exclude<LogEvent, "shown">; now?: Date },
): Promise<boolean> {
  const subject = subjectHash("web", input.merchantId, input.sessionId);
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
      channel: "web",
      subject_hash: shown.subject_hash,
      event: input.event,
      price_rupiah: shown.price_rupiah,
      created_at: input.now ?? new Date(),
    })
    .onConflict((oc) => oc.columns(["offer_id", "event"]).doNothing())
    .execute();
  return true;
}
