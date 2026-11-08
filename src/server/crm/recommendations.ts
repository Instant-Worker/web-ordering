import { sql, type SqlBool } from "kysely";
import type { CartLine, CatalogDish, IdentifiedBy, OrderSource } from "./contracts";
import { ORDER_SOURCES } from "./contracts";
import { inTransaction, toInt, type CrmConn } from "./db";
import { CrmError } from "./errors";
import type { StoreScope } from "./scope";

/**
 * What to suggest next to a guest, and the data behind it. Suggestions come from four places, in
 * this order: the merchant's own offer rules, the customer's habits, dishes often bought together,
 * and what sells most at the store. Everything is filtered through the live catalogue the ordering
 * side passes in, so CRM never suggests a dish that is sold out or not on this channel.
 *
 * Scores are plain statistics computed here. An AI provider can later rank or word these
 * candidates, but it only ever sees what this module returns (ADR-018).
 */

export type Placement = "dish" | "cart" | "checkout" | "kiosk_upsell";
export type OfferType = "upsize" | "bundle" | "cross_sell" | "add_on";
export type RecoSource = "rule" | "habit" | "pairing" | "popular";

export const PLACEMENTS: readonly Placement[] = ["dish", "cart", "checkout", "kiosk_upsell"];
export const OFFER_TYPES: readonly OfferType[] = ["upsize", "bundle", "cross_sell", "add_on"];

// ---------------------------------------------------------------- Behaviour tracking

export const BEHAVIOR_EVENT_TYPES = [
  "menu_view",
  "category_view",
  "dish_view",
  "search",
  "cart_add",
  "cart_remove",
  "option_select",
  "offer_click",
  "offer_dismiss",
  "checkout_start",
] as const;
export type BehaviorEventType = (typeof BEHAVIOR_EVENT_TYPES)[number];

export interface BehaviorEventInput {
  type: BehaviorEventType;
  dishId?: string | null;
  categoryId?: string | null;
  searchQuery?: string | null;
  properties?: Record<string, string | number | boolean>;
  occurredAt: Date;
}

export interface SessionInput {
  id: string;
  merchantId: string;
  anonymousId: string | null;
  storeId: string | null;
  source: OrderSource;
  deviceId: string | null;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MAX_EVENTS_PER_BATCH = 50;
const uuidOrNull = (value: string | null | undefined) => (value && UUID.test(value) ? value : null);

/**
 * Stores a batch of browsing events. Browsers send these, so everything is checked and anything
 * odd is dropped rather than failing the batch. A kiosk session never carries an anonymous id: a
 * shared screen must not tie one guest's browsing to the next guest.
 */
export async function recordBehavior(
  db: CrmConn,
  session: SessionInput,
  events: BehaviorEventInput[],
  now = new Date(),
): Promise<{ accepted: number }> {
  if (!UUID.test(session.id)) throw new CrmError("Sesi tidak valid.");
  if (!ORDER_SOURCES.includes(session.source)) throw new CrmError("Sumber tidak valid.");
  const anonymousId = session.source === "kiosk" ? null : session.anonymousId?.slice(0, 64) || null;
  const valid = events
    .slice(0, MAX_EVENTS_PER_BATCH)
    .filter((e) => BEHAVIOR_EVENT_TYPES.includes(e.type))
    .map((e) => {
      const at = e.occurredAt instanceof Date && !Number.isNaN(e.occurredAt.getTime()) ? e.occurredAt : now;
      // Client clocks drift; keep the order of events but never accept a time in the future or a day old.
      const occurredAt = at > now ? now : at < new Date(now.getTime() - 86_400_000) ? now : at;
      return {
        type: e.type,
        dishId: uuidOrNull(e.dishId),
        categoryId: uuidOrNull(e.categoryId),
        searchQuery: e.type === "search" ? e.searchQuery?.trim().slice(0, 100) || null : null,
        properties: e.properties && typeof e.properties === "object" ? e.properties : {},
        occurredAt,
      };
    })
    .filter((e) => !["dish_view", "cart_add", "cart_remove", "option_select"].includes(e.type) || e.dishId);

  return inTransaction(db, async (trx) => {
    const existing = await trx
      .selectFrom("crm_tracking_sessions")
      .select(["merchant_id", "customer_id"])
      .where("id", "=", session.id)
      .executeTakeFirst();
    if (existing && existing.merchant_id !== session.merchantId) throw new CrmError("Sesi tidak valid.");
    if (existing) {
      await trx.updateTable("crm_tracking_sessions").set({ last_seen_at: now }).where("id", "=", session.id).execute();
    } else {
      await trx
        .insertInto("crm_tracking_sessions")
        .values({
          id: session.id,
          merchant_id: session.merchantId,
          anonymous_id: anonymousId,
          store_id: uuidOrNull(session.storeId),
          source: session.source,
          device_id: uuidOrNull(session.deviceId),
          started_at: now,
          last_seen_at: now,
        })
        .onConflict((oc) => oc.column("id").doNothing())
        .execute();
    }
    if (!valid.length) return { accepted: 0 };
    await trx
      .insertInto("crm_behavior_events")
      .values(
        valid.map((e) => ({
          merchant_id: session.merchantId,
          session_id: session.id,
          customer_id: existing?.customer_id ?? null,
          event_type: e.type,
          dish_id: e.dishId,
          category_id: e.categoryId,
          store_id: uuidOrNull(session.storeId),
          search_query: e.searchQuery,
          properties: JSON.stringify(e.properties),
          occurred_at: e.occurredAt,
          received_at: now,
        })),
      )
      .execute();
    return { accepted: valid.length };
  });
}

/**
 * Ties a session to a customer once the guest identifies (checkout with a phone, a member QR at the
 * kiosk). On a personal phone, earlier anonymous sessions from the same browser are linked too; on a
 * kiosk only the current session is.
 */
export async function identifySession(
  db: CrmConn,
  input: { merchantId: string; sessionId: string; customerId: string; identifiedBy: IdentifiedBy },
): Promise<void> {
  await inTransaction(db, async (trx) => {
    const session = await trx
      .updateTable("crm_tracking_sessions")
      .set({ customer_id: input.customerId, identified_by: input.identifiedBy })
      .where("merchant_id", "=", input.merchantId)
      .where("id", "=", input.sessionId)
      .returning(["anonymous_id"])
      .executeTakeFirst();
    if (!session) return;
    const sessionIds = [input.sessionId];
    if (session.anonymous_id) {
      const earlier = await trx
        .updateTable("crm_tracking_sessions")
        .set({ customer_id: input.customerId })
        .where("merchant_id", "=", input.merchantId)
        .where("anonymous_id", "=", session.anonymous_id)
        .where("customer_id", "is", null)
        .returning("id")
        .execute();
      sessionIds.push(...earlier.map((s) => s.id));
    }
    await trx
      .updateTable("crm_behavior_events")
      .set({ customer_id: input.customerId })
      .where("merchant_id", "=", input.merchantId)
      .where("session_id", "in", sessionIds)
      .where("customer_id", "is", null)
      .execute();
  });
}

// ---------------------------------------------------------------- Nightly scores

/** Weight of each signal in a customer's liking for a dish. Orders count most; views only hint. */
export const AFFINITY_WEIGHTS = { order: 1, cart_add: 0.3, dish_view: 0.1, offer_click: 0.2 } as const;
/** Half-life of a signal: an order from 60 days ago counts half as much as today's. */
export const AFFINITY_HALF_LIFE_DAYS = 60;
const PAIR_WINDOW_DAYS = 180;
const MIN_PAIR_COUNT = 2;

/**
 * Recomputes both score tables for one merchant from scratch: customer-to-dish liking and
 * dish-to-dish pairing (market basket). Run nightly; it replaces the old scores in one transaction.
 */
export async function computeAffinities(db: CrmConn, merchantId: string, now = new Date()): Promise<{ customerRows: number; pairRows: number }> {
  const decay = sql`power(0.5, extract(epoch from (${now}::timestamptz - t)) / 86400.0 / ${AFFINITY_HALF_LIFE_DAYS})`;
  return inTransaction(db, async (trx) => {
    await trx.deleteFrom("crm_customer_affinities").where("merchant_id", "=", merchantId).execute();
    const customer = await sql<{ n: string }>`
      WITH signals AS (
        SELECT o.customer_id, i.dish_id, o.ordered_at AS t, ${AFFINITY_WEIGHTS.order}::numeric AS w, o.id AS order_id
          FROM crm_orders o
          JOIN crm_order_items i ON i.crm_order_id = o.id AND i.depth = 0
         WHERE o.merchant_id = ${merchantId} AND o.customer_id IS NOT NULL AND o.counted_spend > 0
        UNION ALL
        SELECT e.customer_id, e.dish_id, e.occurred_at,
               CASE e.event_type WHEN 'cart_add' THEN ${AFFINITY_WEIGHTS.cart_add}::numeric
                                 WHEN 'offer_click' THEN ${AFFINITY_WEIGHTS.offer_click}::numeric
                                 ELSE ${AFFINITY_WEIGHTS.dish_view}::numeric END, NULL
          FROM crm_behavior_events e
         WHERE e.merchant_id = ${merchantId} AND e.customer_id IS NOT NULL AND e.dish_id IS NOT NULL
           AND e.event_type IN ('dish_view','cart_add','offer_click')
           AND e.occurred_at > ${now}::timestamptz - interval '90 days'
      ),
      options AS (
        SELECT customer_id, dish_id, array_agg(option_id ORDER BY n DESC) FILTER (WHERE rn <= 3) AS usual
          FROM (
            SELECT o.customer_id, p.dish_id, c.customization_option_id AS option_id, count(*) AS n,
                   row_number() OVER (PARTITION BY o.customer_id, p.dish_id ORDER BY count(*) DESC) AS rn
              FROM crm_orders o
              JOIN crm_order_items p ON p.crm_order_id = o.id AND p.depth = 0
              JOIN crm_order_items c ON c.parent_id = p.id AND c.customization_option_id IS NOT NULL
             WHERE o.merchant_id = ${merchantId} AND o.customer_id IS NOT NULL AND o.counted_spend > 0
             GROUP BY 1, 2, 3
          ) ranked
         GROUP BY 1, 2
      ),
      inserted AS (
        INSERT INTO crm_customer_affinities (merchant_id, customer_id, dish_id, score, order_count, usual_options, updated_at)
        SELECT ${merchantId}, s.customer_id, s.dish_id, round(sum(s.w * ${decay}), 4),
               count(DISTINCT s.order_id), coalesce(max(opt.usual), '{}'), ${now}
          FROM signals s
          JOIN crm_customers c ON c.id = s.customer_id AND c.status = 'active'
          LEFT JOIN options opt ON opt.customer_id = s.customer_id AND opt.dish_id = s.dish_id
         GROUP BY s.customer_id, s.dish_id
        HAVING sum(s.w * ${decay}) >= 0.01
        RETURNING 1
      )
      SELECT count(*)::text AS n FROM inserted`.execute(trx);

    await trx.deleteFrom("crm_item_affinities").where("merchant_id", "=", merchantId).execute();
    const pairs = await sql<{ n: string }>`
      WITH baskets AS (
        SELECT DISTINCT o.id AS order_id, i.dish_id
          FROM crm_orders o
          JOIN crm_order_items i ON i.crm_order_id = o.id AND i.depth = 0
         WHERE o.merchant_id = ${merchantId}
           AND o.status NOT IN ('cancelled','expired','pending_payment')
           AND o.ordered_at > ${now}::timestamptz - make_interval(days => ${PAIR_WINDOW_DAYS})
      ),
      total AS (SELECT count(DISTINCT order_id)::numeric AS n FROM baskets),
      single AS (SELECT dish_id, count(*)::numeric AS n FROM baskets GROUP BY dish_id),
      pair AS (
        SELECT a.dish_id, b.dish_id AS related_dish_id, count(*) AS n
          FROM baskets a JOIN baskets b ON a.order_id = b.order_id AND a.dish_id <> b.dish_id
         GROUP BY 1, 2
        HAVING count(*) >= ${MIN_PAIR_COUNT}
      ),
      inserted AS (
        INSERT INTO crm_item_affinities (merchant_id, dish_id, related_dish_id, pair_count, confidence, lift, computed_at)
        SELECT ${merchantId}, p.dish_id, p.related_dish_id, p.n,
               round(p.n / sa.n, 4),
               round((p.n / sa.n) / (sb.n / total.n), 4),
               ${now}
          FROM pair p
          JOIN single sa ON sa.dish_id = p.dish_id
          JOIN single sb ON sb.dish_id = p.related_dish_id
          CROSS JOIN total
        RETURNING 1
      )
      SELECT count(*)::text AS n FROM inserted`.execute(trx);
    return { customerRows: toInt(customer.rows[0]?.n), pairRows: toInt(pairs.rows[0]?.n) };
  });
}

// ---------------------------------------------------------------- Suggestions

export interface RecommendationRequest {
  merchantId: string;
  storeId: string;
  source: OrderSource;
  placement: Placement;
  /** What the menu offers right now at this store and channel. */
  catalog: CatalogDish[];
  cart: CartLine[];
  customerId?: string | null;
  sessionId?: string | null;
  /** The dish being looked at, for placement "dish". */
  viewingDishId?: string | null;
  limit?: number;
  /** Dishes this visit has already been counted as shown (the menu row asks again as the cart changes): no new impression for them. */
  countedDishIds?: readonly string[];
  /** A surface that adds a dish (not a choice on a dish in the cart) has no use for an upsize rule. */
  skipUpsize?: boolean;
  now?: Date;
}

export interface Recommendation {
  impressionId: string;
  recoSource: RecoSource;
  dishId: string;
  name: string;
  price: number;
  imageUrl: string | null;
  headline: string;
  offerRuleId: string | null;
  offerType: OfferType | null;
  /** For an upsize: the customization option to switch to on the trigger dish. */
  optionId: string | null;
  /** A special price set on the rule, when lower than the menu price. */
  specialPrice: number | null;
}

type Candidate = Omit<Recommendation, "impressionId">;
/** With `countedDishIds`, a counted dish comes back with a null id: the caller keeps the id of its first impression. */
export type CountedRecommendation = Omit<Recommendation, "impressionId"> & { impressionId: string | null };

export async function getRecommendations(db: CrmConn, request: RecommendationRequest & { countedDishIds?: undefined }): Promise<Recommendation[]>;
export async function getRecommendations(db: CrmConn, request: RecommendationRequest): Promise<CountedRecommendation[]>;
export async function getRecommendations(db: CrmConn, request: RecommendationRequest): Promise<CountedRecommendation[]> {
  const now = request.now ?? new Date();
  const limit = Math.min(Math.max(request.limit ?? 3, 1), 6);
  const available = new Map(request.catalog.filter((d) => d.available).map((d) => [d.id, d]));
  const inCart = new Set(request.cart.map((l) => l.dishId));
  const focus = new Set(inCart);
  if (request.viewingDishId) focus.add(request.viewingDishId);
  const focusCategories = new Set([...focus].flatMap((id) => available.get(id)?.categoryIds ?? []));
  const cartTotal = request.cart.reduce((sum, l) => sum + l.lineTotal, 0);
  const picked: Candidate[] = [];
  const taken = new Set<string>();
  const push = (c: Candidate) => {
    if (picked.length >= limit) return;
    const key = c.offerType === "upsize" ? `upsize:${c.optionId}` : c.dishId;
    if (taken.has(key)) return;
    taken.add(key);
    picked.push(c);
  };

  // 1. The merchant's own rules.
  const rules = await db
    .selectFrom("crm_offer_rules")
    .selectAll()
    .where("merchant_id", "=", request.merchantId)
    .where("is_active", "=", true)
    .where(sql<boolean>`${request.placement} = ANY(placements)`)
    .where((eb) => eb.or([eb("sources", "is", null), sql<boolean>`${request.source} = ANY(sources)`]))
    .where("min_cart_total", "<=", String(cartTotal))
    .orderBy("priority", "desc")
    .orderBy("created_at")
    .execute();
  for (const rule of rules) {
    const dish = available.get(rule.offer_dish_id);
    if (!dish) continue;
    if (request.skipUpsize && rule.offer_type === "upsize") continue;
    const triggered = rule.trigger_dish_id
      ? focus.has(rule.trigger_dish_id)
      : rule.trigger_category_id
        ? focusCategories.has(rule.trigger_category_id)
        : true;
    if (!triggered) continue;
    if (rule.offer_type === "upsize") {
      const line = request.cart.find((l) => l.dishId === rule.trigger_dish_id);
      if (line?.optionIds.includes(rule.offer_option_id!)) continue;
    } else if (inCart.has(dish.id)) {
      continue;
    }
    const special = rule.special_price === null ? null : toInt(rule.special_price);
    push({
      recoSource: "rule",
      dishId: dish.id,
      name: dish.name,
      price: dish.price,
      imageUrl: dish.imageUrl,
      headline: rule.headline,
      offerRuleId: rule.id,
      offerType: rule.offer_type as OfferType,
      optionId: rule.offer_option_id,
      specialPrice: special !== null && special < dish.price ? special : null,
    });
  }

  const plain = (dish: CatalogDish, source: RecoSource, headline: string): Candidate => ({
    recoSource: source,
    dishId: dish.id,
    name: dish.name,
    price: dish.price,
    imageUrl: dish.imageUrl,
    headline,
    offerRuleId: null,
    offerType: null,
    optionId: null,
    specialPrice: null,
  });

  // 2. What this customer usually has.
  if (picked.length < limit && request.customerId) {
    const habits = await db
      .selectFrom("crm_customer_affinities")
      .select(["dish_id", "order_count"])
      .where("merchant_id", "=", request.merchantId)
      .where("customer_id", "=", request.customerId)
      .orderBy("score", "desc")
      .limit(20)
      .execute();
    for (const habit of habits) {
      const dish = available.get(habit.dish_id);
      if (!dish || focus.has(dish.id)) continue;
      push(plain(dish, "habit", habit.order_count >= 2 ? "Favorit kamu" : "Kamu sempat melihat ini"));
    }
  }

  // 3. What people add to the dishes in focus.
  if (picked.length < limit && focus.size) {
    const pairs = await db
      .selectFrom("crm_item_affinities")
      .select(["dish_id", "related_dish_id", "confidence", "lift"])
      .where("merchant_id", "=", request.merchantId)
      .where("dish_id", "in", [...focus])
      .where("lift", ">", "1")
      .orderBy("confidence", "desc")
      .limit(30)
      .execute();
    for (const pair of pairs) {
      const dish = available.get(pair.related_dish_id);
      if (!dish || focus.has(dish.id)) continue;
      const anchor = available.get(pair.dish_id);
      push(plain(dish, "pairing", anchor ? `Sering dipesan bareng ${anchor.name}` : "Sering dipesan bareng"));
    }
  }

  // 4. Best sellers at this store over the last 30 days.
  if (picked.length < limit) {
    const popular = await topSellingDishIds(db, request.merchantId, { storeId: request.storeId, limit: 20, now });
    for (const dishId of popular) {
      const dish = available.get(dishId);
      if (!dish || focus.has(dish.id)) continue;
      push(plain(dish, "popular", "Paling laris di sini"));
    }
  }

  if (!picked.length) return [];
  const counted = new Set(request.countedDishIds ?? []);
  const fresh = picked.filter((c) => !counted.has(c.dishId));
  const rows = fresh.length
    ? await db
        .insertInto("crm_offer_impressions")
        .values(
          fresh.map((c) => ({
            merchant_id: request.merchantId,
            offer_rule_id: c.offerRuleId,
            reco_source: c.recoSource,
            session_id: uuidOrNull(request.sessionId),
            customer_id: request.customerId ?? null,
            store_id: request.storeId,
            source: request.source,
            placement: request.placement,
            dish_id: c.dishId,
            shown_at: now,
          })),
        )
        .returning("id")
        .execute()
    : [];
  return picked.map((c) => {
    const at = fresh.indexOf(c);
    return { ...c, impressionId: at < 0 ? null : rows[at].id };
  });
}

/** The guest tapped or dismissed a suggestion. A purchase is recorded when the order arrives. */
export async function recordOfferOutcome(
  db: CrmConn,
  merchantId: string,
  impressionId: string,
  outcome: "accepted" | "dismissed",
  now = new Date(),
): Promise<boolean> {
  if (!UUID.test(impressionId)) return false;
  const row = await db
    .updateTable("crm_offer_impressions")
    .set({ outcome, outcome_at: now })
    .where("merchant_id", "=", merchantId)
    .where("id", "=", impressionId)
    .where("outcome", "=", "shown")
    .returning("id")
    .executeTakeFirst();
  return Boolean(row);
}

// ---------------------------------------------------------------- Offer rules (Studio)

export interface OfferRuleInput {
  name: string;
  offerType: OfferType;
  triggerDishId: string | null;
  triggerCategoryId: string | null;
  minCartTotal: number;
  offerDishId: string;
  offerOptionId: string | null;
  headline: string;
  specialPrice: number | null;
  placements: Placement[];
  sources: OrderSource[] | null;
  priority: number;
  isActive: boolean;
}

export interface OfferRule extends OfferRuleInput {
  id: string;
  stats: { shown: number; accepted: number; purchased: number; revenue: number };
}

/**
 * Checks a rule against the merchant's menu. `knownDishIds` and `knownOptionIds` come from the
 * catalogue the ordering side owns, so a rule can never point at another merchant's dish.
 */
export function validateOfferRule(
  input: OfferRuleInput,
  known: { dishIds: Set<string>; categoryIds: Set<string>; optionIds: Set<string> },
): void {
  if (!input.name.trim() || input.name.trim().length > 80) throw new CrmError("Nama aturan wajib diisi, maksimal 80 karakter.");
  if (!OFFER_TYPES.includes(input.offerType)) throw new CrmError("Jenis penawaran tidak dikenal.");
  if (!input.headline.trim() || input.headline.trim().length > 80) throw new CrmError("Judul penawaran wajib diisi, maksimal 80 karakter.");
  if (input.triggerDishId && input.triggerCategoryId) throw new CrmError("Pilih menu atau kategori di keranjang, bukan keduanya.");
  if (input.triggerDishId && !known.dishIds.has(input.triggerDishId)) throw new CrmError("Menu di keranjang tidak ditemukan.");
  if (input.triggerCategoryId && !known.categoryIds.has(input.triggerCategoryId)) throw new CrmError("Kategori di keranjang tidak ditemukan.");
  if (!known.dishIds.has(input.offerDishId)) throw new CrmError("Menu yang ditawarkan tidak ditemukan.");
  if (input.offerType === "upsize") {
    if (!input.triggerDishId) throw new CrmError("Upsize perlu menu di keranjang.");
    if (!input.offerOptionId || !known.optionIds.has(input.offerOptionId)) throw new CrmError("Upsize perlu pilihan ukuran yang ditawarkan.");
    if (input.offerDishId !== input.triggerDishId) throw new CrmError("Upsize menawarkan ukuran lain dari menu yang sama.");
  } else if (input.offerOptionId) {
    throw new CrmError("Pilihan kustomisasi hanya untuk upsize.");
  }
  if (input.offerType !== "upsize" && input.triggerDishId === input.offerDishId) {
    throw new CrmError("Menu yang ditawarkan harus berbeda dari menu di keranjang.");
  }
  if (!Number.isInteger(input.minCartTotal) || input.minCartTotal < 0) throw new CrmError("Minimal belanja tidak valid.");
  if (input.specialPrice !== null && (!Number.isInteger(input.specialPrice) || input.specialPrice < 0)) {
    throw new CrmError("Harga spesial tidak valid.");
  }
  if (!input.placements.length || input.placements.some((p) => !PLACEMENTS.includes(p))) throw new CrmError("Pilih minimal satu tempat tampil.");
  if (input.sources && (!input.sources.length || input.sources.some((s) => !ORDER_SOURCES.includes(s)))) {
    throw new CrmError("Sumber pesanan tidak valid.");
  }
  if (!Number.isInteger(input.priority) || input.priority < -100 || input.priority > 100) throw new CrmError("Prioritas -100 sampai 100.");
}

/** The merchant's offer rules with their numbers since a date; with a scope, numbers from those stores only. */
export async function listOfferRules(db: CrmConn, merchantId: string, since: Date, scope: StoreScope = null): Promise<OfferRule[]> {
  const rows = await db
    .selectFrom("crm_offer_rules as r")
    .leftJoin(
      (eb) =>
        eb
          .selectFrom("crm_offer_impressions")
          .select([
            "offer_rule_id",
            (e) => e.fn.countAll<string>().as("shown"),
            sql<string>`count(*) filter (where outcome in ('accepted','purchased'))`.as("accepted"),
            sql<string>`count(*) filter (where outcome = 'purchased')`.as("purchased"),
            sql<string>`coalesce(sum(added_revenue), 0)`.as("revenue"),
          ])
          .where("merchant_id", "=", merchantId)
          .where("shown_at", ">=", since)
          .where("offer_rule_id", "is not", null)
          .$if(Boolean(scope), (q) => q.where(impressionInScope(scope)))
          .groupBy("offer_rule_id")
          .as("s"),
      (join) => join.onRef("s.offer_rule_id", "=", "r.id"),
    )
    .selectAll("r")
    .select(["s.shown", "s.accepted", "s.purchased", "s.revenue"])
    .where("r.merchant_id", "=", merchantId)
    .orderBy("r.is_active", "desc")
    .orderBy("r.priority", "desc")
    .orderBy("r.created_at")
    .execute();
  return rows.map((r) => ({
    id: r.id,
    name: r.name,
    offerType: r.offer_type as OfferType,
    triggerDishId: r.trigger_dish_id,
    triggerCategoryId: r.trigger_category_id,
    minCartTotal: toInt(r.min_cart_total),
    offerDishId: r.offer_dish_id,
    offerOptionId: r.offer_option_id,
    headline: r.headline,
    specialPrice: r.special_price === null ? null : toInt(r.special_price),
    placements: r.placements as Placement[],
    sources: r.sources as OrderSource[] | null,
    priority: r.priority,
    isActive: r.is_active,
    stats: { shown: toInt(r.shown), accepted: toInt(r.accepted), purchased: toInt(r.purchased), revenue: toInt(r.revenue) },
  }));
}

export async function saveOfferRule(
  db: CrmConn,
  merchantId: string,
  id: string | null,
  input: OfferRuleInput,
  known: Parameters<typeof validateOfferRule>[1],
  now = new Date(),
): Promise<string> {
  validateOfferRule(input, known);
  const values = {
    name: input.name.trim(),
    offer_type: input.offerType,
    trigger_dish_id: input.triggerDishId,
    trigger_category_id: input.triggerCategoryId,
    min_cart_total: input.minCartTotal,
    offer_dish_id: input.offerDishId,
    offer_option_id: input.offerOptionId,
    headline: input.headline.trim(),
    special_price: input.specialPrice,
    placements: input.placements,
    sources: input.sources,
    priority: input.priority,
    is_active: input.isActive,
  };
  if (id) {
    const row = await db
      .updateTable("crm_offer_rules")
      .set({ ...values, updated_at: now })
      .where("merchant_id", "=", merchantId)
      .where("id", "=", id)
      .returning("id")
      .executeTakeFirst();
    if (!row) throw new CrmError("Aturan tidak ditemukan.", "not_found");
    return row.id;
  }
  return (await db.insertInto("crm_offer_rules").values({ merchant_id: merchantId, ...values }).returning("id").executeTakeFirstOrThrow()).id;
}

export async function setOfferRuleActive(db: CrmConn, merchantId: string, id: string, isActive: boolean, now = new Date()) {
  await db
    .updateTable("crm_offer_rules")
    .set({ is_active: isActive, updated_at: now })
    .where("merchant_id", "=", merchantId)
    .where("id", "=", id)
    .execute();
}

/** Deletes a rule that was never shown; one with history is switched off instead, so its numbers stay. */
export async function deleteOfferRule(db: CrmConn, merchantId: string, id: string): Promise<"deleted" | "deactivated"> {
  const shown = await db.selectFrom("crm_offer_impressions").select("id").where("merchant_id", "=", merchantId).where("offer_rule_id", "=", id).executeTakeFirst();
  if (shown) {
    await setOfferRuleActive(db, merchantId, id, false);
    return "deactivated";
  }
  await db.deleteFrom("crm_offer_rules").where("merchant_id", "=", merchantId).where("id", "=", id).execute();
  return "deleted";
}

/** An impression shown at a store in scope. One with no store recorded is left out of a limited view. */
function impressionInScope(scope: StoreScope) {
  const stores = scope ? [...scope] : [];
  return sql<SqlBool>`store_id = ANY(${stores}::uuid[])`;
}

/** How each kind of suggestion performed since a date; with a scope, at those stores only. */
export async function recommendationPerformance(db: CrmConn, merchantId: string, since: Date, scope: StoreScope = null) {
  const rows = await db
    .selectFrom("crm_offer_impressions")
    .select([
      "reco_source",
      (eb) => eb.fn.countAll<string>().as("shown"),
      sql<string>`count(*) filter (where outcome in ('accepted','purchased'))`.as("accepted"),
      sql<string>`count(*) filter (where outcome = 'purchased')`.as("purchased"),
      sql<string>`coalesce(sum(added_revenue), 0)`.as("revenue"),
    ])
    .where("merchant_id", "=", merchantId)
    .where("shown_at", ">=", since)
    .$if(Boolean(scope), (q) => q.where(impressionInScope(scope)))
    .groupBy("reco_source")
    .execute();
  const sources: RecoSource[] = ["rule", "habit", "pairing", "popular"];
  return sources.map((source) => {
    const row = rows.find((r) => r.reco_source === source);
    const shown = toInt(row?.shown);
    const purchased = toInt(row?.purchased);
    return {
      source,
      shown,
      accepted: toInt(row?.accepted),
      purchased,
      revenue: toInt(row?.revenue),
      purchaseRate: shown ? purchased / shown : 0,
    };
  });
}

/**
 * Best-selling dishes of the last `days` days, most sold first, for one store or (null) every store. Orders
 * that were cancelled, expired or never paid do not count. Ties go by dish id, so the order is stable.
 */
export async function topSellingDishIds(
  db: CrmConn,
  merchantId: string,
  options: { storeId?: string | null; days?: number; limit: number; now?: Date },
): Promise<string[]> {
  const since = new Date((options.now ?? new Date()).getTime() - (options.days ?? 30) * 86_400_000);
  const rows = await db
    .selectFrom("crm_order_items as i")
    .innerJoin("crm_orders as o", "o.id", "i.crm_order_id")
    .select(["i.dish_id", (eb) => eb.fn.sum<string>("i.qty").as("qty")])
    .where("o.merchant_id", "=", merchantId)
    .$if(Boolean(options.storeId), (q) => q.where("o.store_id", "=", options.storeId as string))
    .where("i.depth", "=", 0)
    .where("o.status", "not in", ["cancelled", "expired", "pending_payment"])
    .where("o.ordered_at", ">", since)
    .groupBy("i.dish_id")
    .orderBy("qty", "desc")
    .orderBy("i.dish_id")
    .limit(options.limit)
    .execute();
  return rows.map((r) => r.dish_id);
}

/** Last known name of each dish, from order history, for screens that show CRM data without reading the menu. */
export async function dishNames(db: CrmConn, merchantId: string, dishIds: string[]): Promise<Map<string, string>> {
  if (!dishIds.length) return new Map();
  const rows = await db
    .selectFrom("crm_order_items as i")
    .innerJoin("crm_orders as o", "o.id", "i.crm_order_id")
    .select(["i.dish_id", "i.name"])
    .distinctOn("i.dish_id")
    .where("o.merchant_id", "=", merchantId)
    .where("i.depth", "=", 0)
    .where("i.dish_id", "in", dishIds)
    .orderBy("i.dish_id")
    .orderBy("o.ordered_at", "desc")
    .execute();
  return new Map(rows.map((r) => [r.dish_id, r.name]));
}

/** A customer's strongest likes, for the customer page. */
export async function customerInterests(db: CrmConn, merchantId: string, customerId: string, limit = 6) {
  const rows = await db
    .selectFrom("crm_customer_affinities")
    .select(["dish_id", "score", "order_count"])
    .where("merchant_id", "=", merchantId)
    .where("customer_id", "=", customerId)
    .orderBy("score", "desc")
    .limit(limit)
    .execute();
  const names = await dishNames(
    db,
    merchantId,
    rows.map((r) => r.dish_id),
  );
  const top = rows.length ? Number(rows[0].score) : 1;
  return rows.map((r) => ({
    dishId: r.dish_id,
    name: names.get(r.dish_id) ?? "Menu",
    orderCount: r.order_count,
    strength: top > 0 ? Number(r.score) / top : 0,
  }));
}

/** Top pairs across the menu, for the recommendations page. */
export async function topPairs(db: CrmConn, merchantId: string, limit = 10) {
  const rows = await db
    .selectFrom("crm_item_affinities")
    .select(["dish_id", "related_dish_id", "pair_count", "confidence", "lift"])
    .where("merchant_id", "=", merchantId)
    .where("lift", ">", "1")
    .whereRef("dish_id", "<", "related_dish_id")
    .orderBy("pair_count", "desc")
    .limit(limit)
    .execute();
  const names = await dishNames(db, merchantId, [...new Set(rows.flatMap((r) => [r.dish_id, r.related_dish_id]))]);
  return rows.map((r) => ({
    dishId: r.dish_id,
    relatedDishId: r.related_dish_id,
    dishName: names.get(r.dish_id) ?? "Menu",
    relatedName: names.get(r.related_dish_id) ?? "Menu",
    pairCount: r.pair_count,
    confidence: Number(r.confidence),
    lift: Number(r.lift),
  }));
}
