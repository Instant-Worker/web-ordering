import { randomUUID } from "node:crypto";
import { sql } from "kysely";
import { inTransaction, toInt, type CrmConn } from "./db";
import { CrmError } from "./errors";
import { AUTOMATION_TRIGGERS, cancelCampaign, inHoldout, promoCapDays, saveAutomation, sendAgainSkips, type TemplateVariable } from "./messaging";
import { createQuickPromo } from "./quick-promo";
import { getSegment, segmentCondition, type SegmentRules } from "./segments";
import { automationStyleKey, ensureStyleTemplate } from "./styles";
import { localDate } from "./time";

/**
 * Ready suggestions (#400 unit 6, spec §10 A, ADR-069). Each night CRM prepares whole promos for the
 * chances it can see: loyal customers who stopped coming, birthdays this week, points about to
 * expire. The owner sends one in two taps: "Kirim ajakan" opens the filled preview, "Kirim ke N
 * orang" sends. N is counted the way the send counts: WhatsApp consent, a number, the promo cap
 * and the control group, drawn with the seed the send uses.
 */

export type SuggestionKind = "lapsed_loyal" | "birthday_week" | "points_expiring";

/** Who each suggestion is for (decision 6 of #400 for the loyal customers). */
export const SUGGESTION_RULES: Record<SuggestionKind, SegmentRules> = {
  // At least 3 orders, no visit for 30 days, last visit within 180 days.
  lapsed_loyal: { minOrders: 3, inactiveForDays: 30, orderedWithinDays: 180 },
  // Today and the six days after it.
  birthday_week: { birthdayWithinDays: 6 },
  points_expiring: { pointsExpiringWithinDays: 7 },
};

/** The order cards appear in, most valuable first. */
const ORDER: readonly SuggestionKind[] = ["lapsed_loyal", "birthday_week", "points_expiring"];

/** Promo kind of the message style each promo suggestion sends (styles.ts); points send a reminder. */
export const SUGGESTION_PROMO_KIND: Record<SuggestionKind, "lapsed" | "birthday" | null> = {
  lapsed_loyal: "lapsed",
  birthday_week: "birthday",
  points_expiring: null,
};

export const SUGGESTION_HOLDOUT_PERCENT = 10;
export const SUGGESTION_ATTRIBUTION_DAYS = 14;
/** A suggestion that was not sent is gone a day after it was prepared; the next night makes a fresh one. */
const SUGGESTION_TTL_MS = 24 * 3_600_000;

// ---------------------------------------------------------------- The default reward (decision 6)

export interface OrderValueStats {
  /** Completed orders in the last 90 days. */
  count: number;
  /** Their median value after refunds, in rupiah; the lower middle for an even count. */
  median: number;
}

export interface DefaultReward {
  amount: number;
  minSpend: number;
  validDays: number;
  /** False when there were too few orders and the fixed fallback applies. */
  fromOrders: boolean;
}

/** Fewer completed orders than this in 90 days and the fallback reward applies. */
export const REWARD_MIN_ORDERS = 30;
export const REWARD_VALID_DAYS = 14;
const STEP = 5_000;

/**
 * Decision 6 of #400, in integer rupiah: 10% of the merchant's median order over the last 90 days,
 * rounded to the nearest Rp5.000 (half up), at least Rp5.000 and at most Rp25.000; minimum spend is
 * the median rounded down to Rp5.000; valid 14 days. With fewer than 30 orders: Rp10.000 off a
 * minimum spend of Rp30.000.
 */
export function defaultPromoReward(stats: OrderValueStats): DefaultReward {
  if (stats.count < REWARD_MIN_ORDERS || !Number.isInteger(stats.median) || stats.median <= 0) {
    return { amount: 10_000, minSpend: 30_000, validDays: REWARD_VALID_DAYS, fromOrders: false };
  }
  // 10% of the median, in steps of Rp5.000: median / 10 / 5.000 = median / 50.000, kept in integers.
  const steps = Math.floor(stats.median / 50_000) + (stats.median % 50_000 >= 25_000 ? 1 : 0);
  const amount = Math.min(25_000, Math.max(STEP, steps * STEP));
  const minSpend = Math.floor(stats.median / STEP) * STEP;
  return { amount, minSpend, validDays: REWARD_VALID_DAYS, fromOrders: true };
}

/** Completed orders of the last 90 days and their median value after refunds. */
export async function orderValueStats(db: CrmConn, merchantId: string, now: Date): Promise<OrderValueStats> {
  const row = await db
    .selectFrom("crm_orders")
    .select([
      (eb) => eb.fn.countAll<string>().as("count"),
      sql<string | null>`percentile_disc(0.5) WITHIN GROUP (ORDER BY grand_total - refunded_amount)`.as("median"),
    ])
    .where("merchant_id", "=", merchantId)
    .where("status", "=", "completed")
    .where("ordered_at", ">=", new Date(now.getTime() - 90 * 86_400_000))
    .where(sql<boolean>`grand_total - refunded_amount > 0`)
    .executeTakeFirstOrThrow();
  return { count: toInt(row.count), median: toInt(row.median) };
}

// ---------------------------------------------------------------- Who would receive it

export interface AudienceOptions {
  purpose: "marketing" | "transactional";
  /** Days of the promo cap; 0 or less switches it off. Ignored for account messages. */
  capDays: number;
  holdoutPercent: number;
  seed: string;
  /** Left out before the control group is drawn ("Kirim lagi" skips who came back or holds the voucher). */
  exclude?: ReadonlySet<string>;
}

/**
 * How many customers a WhatsApp send to `rules` reaches, and how many the control group keeps back.
 * The same filters `enqueueMessage` applies: an active customer with a number, marketing consent for
 * a promo, no promo within the cap, outside the control group drawn with `seed`.
 */
export async function promoAudience(
  db: CrmConn,
  merchantId: string,
  rules: SegmentRules,
  now: Date,
  options: AudienceOptions,
): Promise<{ audience: number; heldOut: number }> {
  const marketing = options.purpose === "marketing";
  const since = new Date(now.getTime() - Math.max(0, options.capDays) * 86_400_000);
  const rows = await db
    .selectFrom("crm_customers as c")
    .select("c.id")
    .where(segmentCondition(rules, merchantId, now))
    .where((eb) =>
      eb.exists(
        eb
          .selectFrom("crm_identities as i")
          .select(sql`1`.as("one"))
          .where("i.merchant_id", "=", merchantId)
          .whereRef("i.customer_id", "=", "c.id")
          .where("i.kind", "=", "phone"),
      ),
    )
    .$if(marketing, (q) =>
      q.where((eb) =>
        eb.exists(
          eb
            .selectFrom("crm_current_consents as cc")
            .select(sql`1`.as("one"))
            .whereRef("cc.customer_id", "=", "c.id")
            .where("cc.channel", "=", "whatsapp")
            .where("cc.purpose", "=", "marketing")
            .where("cc.granted", "=", true),
        ),
      ),
    )
    .$if(marketing && options.capDays > 0, (q) =>
      q.where((eb) =>
        eb.not(
          eb.exists(
            eb
              .selectFrom("crm_messages as m")
              .select(sql`1`.as("one"))
              .where("m.merchant_id", "=", merchantId)
              .whereRef("m.customer_id", "=", "c.id")
              .where("m.purpose", "=", "marketing")
              .where("m.status", "in", ["queued", "sent", "delivered", "read"])
              .where("m.created_at", ">", since),
          ),
        ),
      ),
    )
    .execute();
  const kept = options.exclude ? rows.filter(({ id }) => !options.exclude!.has(id)) : rows;
  let heldOut = 0;
  for (const { id } of kept) if (inHoldout(options.seed, id, options.holdoutPercent)) heldOut++;
  return { audience: kept.length - heldOut, heldOut };
}

/**
 * How many people a "Kirim lagi" campaign reaches, for its toast (QA smoke of #511): its group, less
 * whoever `sendAgainSkips` leaves out, with the source's control group. Null for another merchant's.
 */
export async function sendAgainAudience(db: CrmConn, merchantId: string, campaignId: string, now: Date): Promise<number | null> {
  const campaign = await db
    .selectFrom("crm_campaigns")
    .select(["id", "segment_id", "holdout_percent", "holdout_seed", "source_campaign_id"])
    .where("merchant_id", "=", merchantId)
    .where("id", "=", campaignId)
    .executeTakeFirst();
  if (!campaign) return null;
  const segment = await getSegment(db, merchantId, campaign.segment_id);
  if (!segment) return null;
  const [capDays, exclude] = await Promise.all([
    promoCapDays(db, merchantId),
    campaign.source_campaign_id ? sendAgainSkips(db, merchantId, campaign.source_campaign_id, now) : Promise.resolve(new Set<string>()),
  ]);
  const counted = await promoAudience(db, merchantId, segment.rules, now, {
    purpose: "marketing",
    capDays,
    holdoutPercent: campaign.holdout_percent,
    seed: campaign.holdout_seed ?? campaign.id,
    exclude,
  });
  return counted.audience;
}

// ---------------------------------------------------------------- Preparing and listing

export interface Suggestion {
  id: string;
  kind: SuggestionKind;
  rules: SegmentRules;
  audience: number;
  /** Kept back by the control group, on top of `audience`. */
  heldOut: number;
  holdoutPercent: number;
  holdoutSeed: string;
  reward: { amount: number; minSpend: number; validDays: number } | null;
  expiresAt: Date;
}

const dayKey = (now: Date) => {
  const { year, month, day } = localDate(now);
  return `${year}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
};

/**
 * Prepares today's suggestions for one merchant. Safe to run more than once a day: the same day's
 * suggestion keeps its seed and is recounted; one with nobody to send to is withdrawn; older ones
 * expire. Points reminders are not suggested while the "Poin mau hangus" automation is on.
 */
export async function refreshSuggestions(db: CrmConn, merchantId: string, now: Date): Promise<number> {
  const day = dayKey(now);
  const expiresAt = new Date(now.getTime() + SUGGESTION_TTL_MS);
  const [capDays, stats, reminding, todays] = await Promise.all([
    promoCapDays(db, merchantId),
    orderValueStats(db, merchantId, now),
    db
      .selectFrom("crm_automations")
      .select("id")
      .where("merchant_id", "=", merchantId)
      .where("trigger", "=", "points_expiring")
      .where("is_active", "=", true)
      .executeTakeFirst(),
    db
      .selectFrom("crm_suggestions")
      .select(["kind", "holdout_seed", "status"])
      .where("merchant_id", "=", merchantId)
      .where("day", "=", sql<Date>`${day}::date`)
      .execute(),
  ]);
  // Yesterday's suggestions that nobody sent are over.
  await db
    .updateTable("crm_suggestions")
    .set({ status: "expired", updated_at: now })
    .where("merchant_id", "=", merchantId)
    .where("status", "=", "open")
    .where("day", "<", sql<Date>`${day}::date`)
    .execute();
  const reward = defaultPromoReward(stats);
  let open = 0;
  for (const kind of ORDER) {
    const today = todays.find((t) => t.kind === kind);
    // Sent or dismissed today: done for today.
    if (today && today.status !== "open") continue;
    const promo = SUGGESTION_PROMO_KIND[kind] !== null;
    const seed = today?.holdout_seed ?? randomUUID();
    const counted =
      kind === "points_expiring" && reminding
        ? { audience: 0, heldOut: 0 }
        : await promoAudience(db, merchantId, SUGGESTION_RULES[kind], now, {
            purpose: promo ? "marketing" : "transactional",
            capDays,
            holdoutPercent: promo ? SUGGESTION_HOLDOUT_PERCENT : 0,
            seed,
          });
    if (counted.audience === 0) {
      if (today) {
        await db
          .updateTable("crm_suggestions")
          .set({ status: "expired", updated_at: now })
          .where("merchant_id", "=", merchantId)
          .where("kind", "=", kind)
          .where("day", "=", sql<Date>`${day}::date`)
          .where("status", "=", "open")
          .execute();
      }
      continue;
    }
    const values = {
      rules: JSON.stringify(SUGGESTION_RULES[kind]),
      audience: counted.audience,
      held_out: counted.heldOut,
      holdout_percent: promo ? SUGGESTION_HOLDOUT_PERCENT : 0,
      reward_amount: promo ? reward.amount : null,
      reward_min_spend: promo ? reward.minSpend : null,
      reward_valid_days: promo ? reward.validDays : null,
      expires_at: expiresAt,
      updated_at: now,
    };
    await db
      .insertInto("crm_suggestions")
      .values({ merchant_id: merchantId, kind, day: sql<Date>`${day}::date`, holdout_seed: seed, created_at: now, ...values })
      .onConflict((oc) => oc.columns(["merchant_id", "kind", "day"]).doUpdateSet(values).where("crm_suggestions.status", "=", "open"))
      .execute();
    open++;
  }
  return open;
}

type SuggestionRow = {
  id: string;
  kind: string;
  rules: unknown;
  audience: number;
  held_out: number;
  holdout_percent: number;
  holdout_seed: string;
  reward_amount: number | null;
  reward_min_spend: number | null;
  reward_valid_days: number | null;
  expires_at: Date;
};

const columns = [
  "id",
  "kind",
  "rules",
  "audience",
  "held_out",
  "holdout_percent",
  "holdout_seed",
  "reward_amount",
  "reward_min_spend",
  "reward_valid_days",
  "expires_at",
] as const;

function toSuggestion(row: SuggestionRow): Suggestion {
  return {
    id: row.id,
    kind: row.kind as SuggestionKind,
    rules: (typeof row.rules === "string" ? JSON.parse(row.rules) : row.rules) as SegmentRules,
    audience: row.audience,
    heldOut: row.held_out,
    holdoutPercent: row.holdout_percent,
    holdoutSeed: row.holdout_seed,
    reward:
      row.reward_amount !== null
        ? { amount: row.reward_amount, minSpend: row.reward_min_spend ?? 0, validDays: row.reward_valid_days ?? REWARD_VALID_DAYS }
        : null,
    expiresAt: row.expires_at,
  };
}

/** The open suggestions, most valuable first, at most `limit`. */
export async function listSuggestions(db: CrmConn, merchantId: string, now: Date, limit = 3): Promise<Suggestion[]> {
  const rows = await db
    .selectFrom("crm_suggestions")
    .select(columns)
    .where("merchant_id", "=", merchantId)
    .where("status", "=", "open")
    .where("expires_at", ">", now)
    .where("audience", ">", 0)
    .execute();
  return rows
    .map(toSuggestion)
    .sort((a, b) => ORDER.indexOf(a.kind) - ORDER.indexOf(b.kind))
    .slice(0, limit);
}

export async function getSuggestion(db: CrmConn, merchantId: string, id: string, now: Date): Promise<Suggestion | null> {
  const row = await db
    .selectFrom("crm_suggestions")
    .select(columns)
    .where("merchant_id", "=", merchantId)
    .where("id", "=", id)
    .where("status", "=", "open")
    .where("expires_at", ">", now)
    .executeTakeFirst();
  return row ? toSuggestion(row) : null;
}

export async function dismissSuggestion(db: CrmConn, merchantId: string, id: string, now: Date): Promise<void> {
  await db
    .updateTable("crm_suggestions")
    .set({ status: "dismissed", updated_at: now })
    .where("merchant_id", "=", merchantId)
    .where("id", "=", id)
    .where("status", "=", "open")
    .execute();
}

/**
 * Sends a promo suggestion as it was prepared: its group, reward and control group, in the chosen
 * approved message style. One transaction with the suggestion marked sent; the form's key makes a
 * double tap one promo.
 */
export async function sendSuggestion(
  db: CrmConn,
  merchantId: string,
  input: { suggestionId: string; creationKey: string; templateId: string; name: string },
  createdBy: string | null,
  now = new Date(),
): Promise<{ campaignId: string; created: boolean }> {
  return inTransaction(db, async (trx) => {
    const row = await trx
      .selectFrom("crm_suggestions")
      .select([...columns, "status", "campaign_id"])
      .where("merchant_id", "=", merchantId)
      .where("id", "=", input.suggestionId)
      .forUpdate()
      .executeTakeFirst();
    if (!row) throw new CrmError("Saran tidak ditemukan.", "not_found");
    // A second tap after the first one sent it: the same promo.
    if (row.status === "sent" && row.campaign_id) return { campaignId: row.campaign_id, created: false };
    if (row.status !== "open" || row.expires_at <= now) throw new CrmError("Saran ini sudah lewat. Muat ulang halaman untuk saran terbaru.");
    const suggestion = toSuggestion(row);
    if (!SUGGESTION_PROMO_KIND[suggestion.kind] || !suggestion.reward) throw new CrmError("Saran ini dikirim sebagai pengingat, bukan promo.");
    const result = await createQuickPromo(
      trx,
      merchantId,
      {
        creationKey: input.creationKey,
        name: input.name,
        rules: suggestion.rules,
        templateId: input.templateId,
        reward: { kind: "amount", amount: suggestion.reward.amount, minSpend: suggestion.reward.minSpend },
        rewardValidDays: suggestion.reward.validDays,
        holdoutPercent: suggestion.holdoutPercent,
        holdoutSeed: suggestion.holdoutSeed,
        attributionDays: SUGGESTION_ATTRIBUTION_DAYS,
        sendAt: null,
      },
      { segment: { tierIds: new Set(), dishIds: new Set(), storeIds: new Set() }, dishIds: new Set() },
      createdBy,
      now,
    );
    await trx
      .updateTable("crm_suggestions")
      .set({ status: "sent", campaign_id: result.campaignId, updated_at: now })
      .where("merchant_id", "=", merchantId)
      .where("id", "=", input.suggestionId)
      .execute();
    return result;
  });
}

/**
 * "Batalkan" on the send toast (QA smoke of #511): cancels the promo and, when none of its messages was
 * claimed yet, brings back the suggestion it came from, so the owner can send it again today. Once a
 * message was claimed the promo went out, and the suggestion stays sent.
 */
export async function cancelSuggestionSend(db: CrmConn, merchantId: string, campaignId: string, now = new Date()): Promise<void> {
  await inTransaction(db, async (trx) => {
    await cancelCampaign(trx, merchantId, campaignId);
    await trx
      .updateTable("crm_suggestions")
      .set({ status: "open", campaign_id: null, updated_at: now })
      .where("merchant_id", "=", merchantId)
      .where("campaign_id", "=", campaignId)
      .where("status", "=", "sent")
      .where((eb) =>
        eb.not(
          eb.exists(
            eb
              .selectFrom("crm_messages as m")
              .select(sql`1`.as("one"))
              .where("m.merchant_id", "=", merchantId)
              .where("m.campaign_id", "=", campaignId)
              .where("m.claimed_at", "is not", null),
          ),
        ),
      )
      .execute();
  });
}

/** Days ahead the points reminder warns; the same window the suggestion counts. */
export const POINTS_REMINDER_DAYS = SUGGESTION_RULES.points_expiring.pointsExpiringWithinDays!;

/**
 * "Ingatkan" on the points card: switches on the "Poin akan hangus" automation instead of sending
 * once, so the next customers are reminded too. An automation the merchant already has is switched
 * on as it was set; otherwise one is made with the approved santai reminder, 7 days ahead. The
 * reminder is an account message, so it needs no promo consent and gives no voucher.
 */
export async function switchOnPointsReminder(db: CrmConn, merchantId: string, suggestionId: string, now = new Date()): Promise<{ created: boolean }> {
  return inTransaction(db, async (trx) => {
    const row = await trx
      .selectFrom("crm_suggestions")
      .select(["kind", "status"])
      .where("merchant_id", "=", merchantId)
      .where("id", "=", suggestionId)
      .forUpdate()
      .executeTakeFirst();
    if (!row || row.kind !== "points_expiring") throw new CrmError("Saran tidak ditemukan.", "not_found");
    if (row.status === "reminding") return { created: false };
    if (row.status !== "open") throw new CrmError("Saran ini sudah lewat. Muat ulang halaman untuk saran terbaru.");
    const existing = await trx
      .selectFrom("crm_automations")
      .select("id")
      .where("merchant_id", "=", merchantId)
      .where("trigger", "=", "points_expiring")
      .orderBy("created_at")
      .executeTakeFirst();
    if (existing) {
      await trx.updateTable("crm_automations").set({ is_active: true }).where("merchant_id", "=", merchantId).where("id", "=", existing.id).execute();
    } else {
      const template = await ensureStyleTemplate(trx, merchantId, automationStyleKey("points_expiring", "santai"));
      await saveAutomation(trx, merchantId, null, {
        name: AUTOMATION_TRIGGERS.find((t) => t.key === "points_expiring")!.name,
        trigger: "points_expiring",
        days: POINTS_REMINDER_DAYS,
        templateId: template.id,
        voucherProgramId: null,
        cooldownDays: 30,
        isActive: true,
      });
    }
    await trx
      .updateTable("crm_suggestions")
      .set({ status: "reminding", updated_at: now })
      .where("merchant_id", "=", merchantId)
      .where("id", "=", suggestionId)
      .execute();
    return { created: !existing };
  });
}

// ---------------------------------------------------------------- Preview

/** A piece of a message preview; `filled` pieces came from the customer or the promo and are highlighted. */
export interface PreviewPart {
  text: string;
  filled: boolean;
}

/** The message as one customer would read it, split so the filled-in parts can be highlighted. */
export function previewParts(body: string, vars: Partial<Record<TemplateVariable, string>>): PreviewPart[] {
  const parts: PreviewPart[] = [];
  let last = 0;
  for (const match of body.matchAll(/\{\{\s*([a-z_]+)\s*\}\}/g)) {
    if (match.index > last) parts.push({ text: body.slice(last, match.index), filled: false });
    const value = vars[match[1] as TemplateVariable];
    parts.push(value === undefined ? { text: match[0], filled: false } : { text: value, filled: true });
    last = match.index + match[0].length;
  }
  if (last < body.length) parts.push({ text: body.slice(last), filled: false });
  return parts;
}

/** A first name from the group for the preview, or null when nobody in it gave one. */
export async function previewName(db: CrmConn, merchantId: string, rules: SegmentRules, now: Date): Promise<string | null> {
  const row = await db
    .selectFrom("crm_customers as c")
    .select("c.full_name")
    .where(segmentCondition(rules, merchantId, now))
    .where("c.full_name", "is not", null)
    .where(sql<boolean>`trim(c.full_name) <> ''`)
    .orderBy("c.last_order_at", "desc")
    .limit(1)
    .executeTakeFirst();
  return row?.full_name?.trim().split(/\s+/)[0] ?? null;
}
