import { sql, type Expression, type SqlBool } from "kysely";
import { maskStaffEmail, maskStaffPhone, normalizeEmail, normalizePhone, type ContactView } from "./contact";
import { inTransaction, toInt, type CrmConn, type CrmTx } from "./db";
import { CrmError } from "./errors";
import { ensureProgram, reevaluateTiers, windowStart } from "./program";
import { LAPSED_NOTE, LAPSED_RULES } from "./lapsed";
import { customerInScope, type CustomerEb, type StoreScope } from "./scope";
import { segmentCondition } from "./segments";
import type { SuppressedReason } from "./suppressed-reasons";
import { monthStart } from "./time";
import { fillStampCardsAfterVerification, type RewardOnSale } from "./stamps";
import { liveStampsOf } from "./live-stamps";
import { isPhoneErased, markPhonesErased } from "./erased-identities";

export interface ContactInput {
  phone?: string | null;
  email?: string | null;
  name?: string | null;
}

export interface IdentifyResult {
  customerId: string;
  created: boolean;
  /** Customers folded into this one because the phone and email belonged to different profiles. */
  mergedIds: string[];
}

/**
 * Finds the customer for a phone number and/or email, creating one when neither is known. This is
 * how a guest who types a number at checkout gets an account without signing up.
 *
 * When the phone belongs to one customer and the email to another, the two are the same person and
 * are merged into the older profile. A new phone or email is added to the customer as unverified.
 * Returns null when neither value is usable.
 */
export async function identifyCustomer(
  db: CrmConn,
  merchantId: string,
  contact: ContactInput,
  now: Date = new Date(),
  /**
   * An order's guest (`applyOrderSnapshot`): never matched to a test customer (ADR-079). A real guest
   * who types a test customer's number or email keeps their sale in the figures: it goes to the real
   * customer the other value names, or stays unidentified, and the test profile is left as it was.
   */
  options: { realOnly?: boolean } = {},
): Promise<IdentifyResult | null> {
  const phone = normalizePhone(contact.phone);
  const email = normalizeEmail(contact.email);
  if (!phone && !email) return null;
  const name = contact.name?.trim().slice(0, 80) || null;

  return inTransaction(db, async (trx) => {
    // One lock per merchant and value, so two orders from the same new number cannot make two profiles.
    for (const key of [phone && `phone:${phone}`, email && `email:${email}`].filter(Boolean) as string[]) {
      await sql`SELECT pg_advisory_xact_lock(hashtextextended(${`crm:${merchantId}:${key}`}, 0))`.execute(trx);
    }
    // An erased guest's number does not make a profile again; their orders stay in sales reports (#624).
    if (phone && (await isPhoneErased(trx, merchantId, phone))) return null;
    const values = [phone, email].filter(Boolean) as string[];
    const matched = await trx
      .selectFrom("crm_identities as i")
      .innerJoin("crm_customers as c", "c.id", "i.customer_id")
      .select(["i.kind", "i.value", "c.id", "c.created_at", "c.full_name", "c.is_test"])
      .where("i.merchant_id", "=", merchantId)
      .where("i.value", "in", values)
      .where("c.status", "=", "active")
      .execute();
    const found = options.realOnly ? matched.filter((row) => !row.is_test) : matched;
    // The only match is a test customer's: no profile can take the value, so the order stays unidentified.
    if (!found.length && matched.length) return null;
    const byPhone = found.find((row) => row.kind === "phone" && row.value === phone);
    const byEmail = found.find((row) => row.kind === "email" && row.value === email);

    let customerId: string;
    let created = false;
    const mergedIds: string[] = [];
    if (byPhone && byEmail && byPhone.id !== byEmail.id && byPhone.is_test !== byEmail.is_test) {
      // A test customer and a real one are never merged (ADR-079): the number decides, the email stays where it is.
      customerId = byPhone.id;
    } else if (byPhone && byEmail && byPhone.id !== byEmail.id) {
      const [keep, drop] = byPhone.created_at <= byEmail.created_at ? [byPhone, byEmail] : [byEmail, byPhone];
      await mergeCustomers(trx, merchantId, keep.id, drop.id, now);
      customerId = keep.id;
      mergedIds.push(drop.id);
    } else if (byPhone || byEmail) {
      customerId = (byPhone ?? byEmail)!.id;
    } else {
      await ensureProgram(trx, merchantId);
      const row = await trx
        .insertInto("crm_customers")
        .values({ merchant_id: merchantId, full_name: name, created_at: now, updated_at: now })
        .returning("id")
        .executeTakeFirstOrThrow();
      customerId = row.id;
      created = true;
    }

    for (const [kind, value] of [
      ["phone", phone],
      ["email", email],
    ] as const) {
      if (!value) continue;
      await trx
        .insertInto("crm_identities")
        .values({ merchant_id: merchantId, customer_id: customerId, kind, value, created_at: now })
        .onConflict((oc) => oc.columns(["merchant_id", "kind", "value"]).doNothing())
        .execute();
    }
    if (name) {
      // A name typed at checkout fills an empty profile; it never overwrites one the customer or staff set.
      await trx
        .updateTable("crm_customers")
        .set({ full_name: name, updated_at: now })
        .where("id", "=", customerId)
        .where("full_name", "is", null)
        .execute();
    }
    if (created) await reevaluateTiers(trx, merchantId, [customerId], now, "spend");
    return { customerId, created, mergedIds };
  });
}

/** Resolves a customer that was merged away to the profile that absorbed it. */
export async function resolveCustomerId(db: CrmConn, merchantId: string, customerId: string): Promise<string | null> {
  let id: string | null = customerId;
  for (let hop = 0; hop < 5 && id; hop++) {
    const row = await db
      .selectFrom("crm_customers")
      .select(["id", "status", "merged_into_id"])
      .where("merchant_id", "=", merchantId)
      .where("id", "=", id)
      .executeTakeFirst();
    if (!row) return null;
    if (row.status === "active") return row.id;
    if (row.status === "erased") return null;
    id = row.merged_into_id;
  }
  return null;
}

/**
 * Moves everything of `dropId` to `keepId`: identities, orders, points, vouchers, consents,
 * messages and behaviour. The dropped profile stays as a pointer (status merged) so old references
 * still resolve.
 */
async function mergeCustomers(trx: CrmTx, merchantId: string, keepId: string, dropId: string, now: Date): Promise<void> {
  if (keepId === dropId) return;
  const move = { customer_id: keepId };
  await trx.updateTable("crm_identities").set(move).where("merchant_id", "=", merchantId).where("customer_id", "=", dropId).execute();
  await trx.updateTable("crm_orders").set(move).where("merchant_id", "=", merchantId).where("customer_id", "=", dropId).execute();
  await trx.updateTable("crm_point_transactions").set(move).where("merchant_id", "=", merchantId).where("customer_id", "=", dropId).execute();
  await trx.updateTable("crm_point_lots").set(move).where("merchant_id", "=", merchantId).where("customer_id", "=", dropId).execute();
  await trx.updateTable("crm_vouchers").set(move).where("merchant_id", "=", merchantId).where("customer_id", "=", dropId).execute();
  await trx.updateTable("crm_voucher_redemptions").set(move).where("merchant_id", "=", merchantId).where("customer_id", "=", dropId).execute();
  await trx.updateTable("crm_consents").set(move).where("merchant_id", "=", merchantId).where("customer_id", "=", dropId).execute();
  await trx.updateTable("crm_unsubscribe_log").set(move).where("merchant_id", "=", merchantId).where("customer_id", "=", dropId).execute();
  await trx.updateTable("crm_messages").set(move).where("merchant_id", "=", merchantId).where("customer_id", "=", dropId).execute();
  await trx.updateTable("crm_tier_changes").set(move).where("merchant_id", "=", merchantId).where("customer_id", "=", dropId).execute();
  await trx.updateTable("crm_member_tokens").set(move).where("merchant_id", "=", merchantId).where("customer_id", "=", dropId).execute();
  await trx.updateTable("crm_tracking_sessions").set(move).where("merchant_id", "=", merchantId).where("customer_id", "=", dropId).execute();
  await trx.updateTable("crm_behavior_events").set(move).where("merchant_id", "=", merchantId).where("customer_id", "=", dropId).execute();
  await trx.updateTable("crm_offer_impressions").set(move).where("merchant_id", "=", merchantId).where("customer_id", "=", dropId).execute();
  // Segment snapshots and affinity scores are rebuilt, so the dropped rows simply go.
  await trx.deleteFrom("crm_segment_members").where("merchant_id", "=", merchantId).where("customer_id", "=", dropId).execute();
  await trx.deleteFrom("crm_customer_affinities").where("customer_id", "=", dropId).execute();

  const dropped = await trx
    .selectFrom("crm_customers")
    .select(["full_name", "birth_date"])
    .where("id", "=", dropId)
    .executeTakeFirstOrThrow();
  await trx
    .updateTable("crm_customers")
    .set({
      full_name: sql`coalesce(full_name, ${dropped.full_name})`,
      birth_date: sql`coalesce(birth_date, ${dropped.birth_date})`,
      updated_at: now,
    })
    .where("id", "=", keepId)
    .execute();
  await trx
    .updateTable("crm_customers")
    .set({ status: "merged", merged_into_id: keepId, points_balance: 0, order_count: 0, total_spent: 0, updated_at: now })
    .where("id", "=", dropId)
    .execute();
  await refreshCustomerTotals(trx, keepId);
  await reevaluateTiers(trx, merchantId, [keepId], now, "spend");
}

/**
 * Recomputes a customer's balance and order totals from the ledger and the order log. They are
 * stored for fast lists and segments; the ledger and the orders remain the truth.
 */
export async function refreshCustomerTotals(db: CrmConn, customerId: string): Promise<void> {
  await db
    .updateTable("crm_customers")
    .set({
      points_balance: sql`(SELECT coalesce(sum(points_remaining), 0) FROM crm_point_lots WHERE customer_id = ${customerId})`,
      // One table bill (bill_ref) is one visit, however many rounds it took.
      order_count: sql`(SELECT count(DISTINCT coalesce(bill_ref, id)) FROM crm_orders WHERE customer_id = ${customerId} AND counted_spend > 0)`,
      total_spent: sql`(SELECT coalesce(sum(counted_spend), 0) FROM crm_orders WHERE customer_id = ${customerId})`,
      first_order_at: sql`(SELECT min(ordered_at) FROM crm_orders WHERE customer_id = ${customerId} AND counted_spend > 0)`,
      last_order_at: sql`(SELECT max(ordered_at) FROM crm_orders WHERE customer_id = ${customerId} AND counted_spend > 0)`,
    })
    .where("id", "=", customerId)
    .execute();
}

export type ConsentChannel = "whatsapp" | "email";
export type ConsentSource = "checkout" | "kiosk" | "counter" | "studio" | "unsubscribe" | "import" | "email_confirm" | "poin_saya" | "whatsapp_reply";

export async function recordConsent(
  db: CrmConn,
  merchantId: string,
  customerId: string,
  channel: ConsentChannel,
  granted: boolean,
  source: ConsentSource,
  recordedBy: string | null = null,
  now: Date = new Date(),
  /** Set only by a WhatsApp reply: the sending number and the struk the guest answered. */
  via?: { channelId: string | null; messageId: string },
): Promise<boolean> {
  const customer = await db.selectFrom("crm_customers").select("id").where("merchant_id", "=", merchantId).where("id", "=", customerId).executeTakeFirst();
  if (!customer) throw new CrmError("Pelanggan tidak ditemukan.", "not_found");
  const current = await db
    .selectFrom("crm_current_consents")
    .select("granted")
    .where("merchant_id", "=", merchantId)
    .where("customer_id", "=", customerId)
    .where("channel", "=", channel)
    .where("purpose", "=", "marketing")
    .executeTakeFirst();
  // Unchanged: nothing is recorded, and false tells the caller nothing needs recounting.
  if (current?.granted === granted) return false;
  await db
    .insertInto("crm_consents")
    .values({
      merchant_id: merchantId,
      customer_id: customerId,
      channel,
      purpose: "marketing",
      granted,
      source,
      recorded_by: recordedBy,
      recorded_at: now,
      ...(via ? { channel_id: via.channelId, message_id: via.messageId } : {}),
    })
    .execute();
  return true;
}

export interface CustomerListItem {
  id: string;
  name: string | null;
  phone: string | null;
  email: string | null;
  tierName: string | null;
  tierColor: string | null;
  pointsBalance: number;
  orderCount: number;
  totalSpent: number;
  lastOrderAt: Date | null;
  createdAt: Date;
}

export const CUSTOMER_FILTER_KEYS = ["all", "new", "lapsed", "top_level", "birthday"] as const;
export type CustomerFilter = (typeof CUSTOMER_FILTER_KEYS)[number];

/**
 * The chips of Daftar pelanggan (design crm-2). A chip whose rule leaves people out says so under the
 * chips: "Lama tidak datang" stops at 6 months, as on the promo screen (review 5588323952).
 */
export const CUSTOMER_FILTERS: readonly { key: CustomerFilter; label: string; note?: string }[] = [
  { key: "all", label: "Semua" },
  { key: "new", label: "Baru bulan ini" },
  { key: "lapsed", label: "Lama tidak datang", note: LAPSED_NOTE },
  { key: "top_level", label: "Level tertinggi" },
  { key: "birthday", label: "Ulang tahun bulan ini" },
];

/** The chips a programme offers: a stamp card has no levels, so no "Level tertinggi" (#579 item 2). */
export function customerFiltersFor(mode: string): readonly { key: CustomerFilter; label: string; note?: string }[] {
  return mode === "stamps" ? CUSTOMER_FILTERS.filter((f) => f.key !== "top_level") : CUSTOMER_FILTERS;
}

/**
 * Customer `c` matches a Daftar pelanggan chip. The one predicate behind the list and its download
 * ("Unduh daftar", review of #511), so the file always holds the rows on screen. "Lama tidak datang"
 * and "Ulang tahun bulan ini" are the promo groups' own rules (`LAPSED_RULES`, `birthdayThisMonth`).
 */
export function customerFilterCondition(filter: CustomerFilter | undefined, merchantId: string, now: Date) {
  return (eb: CustomerEb): Expression<SqlBool> => {
    switch (filter) {
      case "new":
        return eb("c.created_at", ">=", monthStart(now));
      case "lapsed":
        return segmentCondition(LAPSED_RULES, merchantId, now)(eb);
      case "birthday":
        return segmentCondition({ birthdayThisMonth: true }, merchantId, now)(eb);
      case "top_level":
        // The merchant's highest level above the first one; with one level nobody is "highest".
        return sql<SqlBool>`c.tier_id IN (SELECT id FROM crm_tiers WHERE merchant_id = ${merchantId} AND rank > 0
          AND rank = (SELECT max(rank) FROM crm_tiers WHERE merchant_id = ${merchantId} AND rank > 0))`;
      default:
        return sql<SqlBool>`true`;
    }
  };
}

export interface CustomerListQuery {
  filter?: CustomerFilter;
  /** The clock the filters read; defaults to now. */
  now?: Date;
  search?: string;
  tierId?: string;
  /** `stamps` orders by the live stamp count, the number the stamp screens show (#574 review). */
  sort?: "recent" | "spend" | "points" | "stamps" | "new";
  page?: number;
  pageSize?: number;
  /** Only customers who ordered at one of these stores; null or absent means all. */
  scope?: StoreScope;
  /** "masked" for staff who may only read CRM (#550): phone and email leave this function masked. */
  contact?: ContactView;
}

/**
 * Customer `c` matches what staff typed: part of the name, phone or email, or the phone number in
 * any form (0812…, +62 812…, digits without the leading 0). Null for an empty search.
 */
export function customerSearch(raw: string | null | undefined) {
  const search = raw?.trim();
  if (!search) return null;
  const phone = normalizePhone(search);
  const like = `%${search.toLowerCase().replace(/[\\%_]/g, (m) => `\\${m}`)}%`;
  return (eb: CustomerEb) =>
    eb.or([
      eb(sql`lower(c.full_name)`, "like", like),
      eb.exists(
        eb
          .selectFrom("crm_identities as i")
          .select("i.id")
          .whereRef("i.customer_id", "=", "c.id")
          .where((inner) =>
            inner.or([
              inner("i.value", "like", like),
              ...(phone ? [inner("i.value", "=", phone)] : []),
              // Digits typed without the country code still find the number.
              ...(/^\d{4,}$/.test(search) ? [inner("i.value", "like", `%${search.replace(/^0/, "")}%`)] : []),
            ]),
          ),
      ),
    ]);
}

export async function listCustomers(
  db: CrmConn,
  merchantId: string,
  query: CustomerListQuery = {},
): Promise<{ items: CustomerListItem[]; total: number; page: number; pageSize: number }> {
  const pageSize = Math.min(Math.max(query.pageSize ?? 25, 1), 100);
  const page = Math.max(query.page ?? 1, 1);
  let base = db
    .selectFrom("crm_customers as c")
    .leftJoin("crm_tiers as t", "t.id", "c.tier_id")
    .where("c.merchant_id", "=", merchantId)
    .where("c.status", "=", "active")
    // Test customers have their own list, for the owner (ADR-079).
    .where("c.is_test", "=", false)
    .where(customerInScope(query.scope ?? null));
  if (query.tierId) base = base.where("c.tier_id", "=", query.tierId);
  const now = query.now ?? new Date();
  if (query.filter && query.filter !== "all") base = base.where(customerFilterCondition(query.filter, merchantId, now));
  const search = customerSearch(query.search);
  if (search) base = base.where(search);
  const totalRow = await base.select((eb) => eb.fn.countAll<string>().as("count")).executeTakeFirstOrThrow();
  // The stamp screens show `liveStampCounts`, so their "Stempel terbanyak" must order by that same sum
  // and not by `points_balance`: the cached balance counts stamps past their date until the nightly
  // sweep closes them, which put a row with 0 live stamps above one with 2 (#574 review).
  const liveStamps = liveStampsOf(query.now ?? new Date());
  const order =
    query.sort === "stamps"
      ? sql`${liveStamps} DESC, c.id`
      : query.sort === "spend"
        ? sql`c.total_spent DESC, c.id`
        : query.sort === "points"
          ? sql`c.points_balance DESC, c.id`
          : query.sort === "new"
            ? sql`c.created_at DESC, c.id`
            : sql`c.last_order_at DESC NULLS LAST, c.created_at DESC, c.id`;
  const rows = await base
    .select([
      "c.id",
      "c.full_name",
      "c.points_balance",
      "c.order_count",
      "c.total_spent",
      "c.last_order_at",
      "c.created_at",
      "t.name as tier_name",
      "t.color as tier_color",
      sql<string | null>`(SELECT value FROM crm_identities WHERE customer_id = c.id AND kind = 'phone' ORDER BY created_at LIMIT 1)`.as("phone"),
      sql<string | null>`(SELECT value FROM crm_identities WHERE customer_id = c.id AND kind = 'email' ORDER BY created_at LIMIT 1)`.as("email"),
    ])
    .orderBy(order)
    .limit(pageSize)
    .offset((page - 1) * pageSize)
    .execute();
  return {
    items: rows.map((row) => ({
      id: row.id,
      name: row.full_name,
      phone: row.phone && query.contact === "masked" ? maskStaffPhone(row.phone) : row.phone,
      email: row.email && query.contact === "masked" ? maskStaffEmail(row.email) : row.email,
      tierName: row.tier_name,
      tierColor: row.tier_color,
      pointsBalance: toInt(row.points_balance),
      orderCount: row.order_count,
      totalSpent: toInt(row.total_spent),
      lastOrderAt: row.last_order_at,
      createdAt: row.created_at,
    })),
    total: toInt(totalRow.count),
    page,
    pageSize,
  };
}

export interface CustomerDetail {
  id: string;
  name: string | null;
  birthDate: string | null;
  status: string;
  /** Added by the owner for QA (ADR-079). */
  isTest: boolean;
  createdAt: Date;
  tier: { id: string; name: string; color: string; rank: number; earnMultiplier: number } | null;
  nextTier: { name: string; minSpend: number; color: string } | null;
  windowSpend: number;
  pointsBalance: number;
  pointsValue: number;
  orderCount: number;
  totalSpent: number;
  firstOrderAt: Date | null;
  lastOrderAt: Date | null;
  identities: { id: string; kind: "phone" | "email"; value: string; verifiedAt: Date | null }[];
  /** Promo consent per channel (purpose marketing). */
  consents: { channel: ConsentChannel; granted: boolean; source: string; recordedAt: Date }[];
  /** STOP SEMUA on WhatsApp: account messages (struk, poin, level) are held from this time (#625); null when not stopped. */
  accountStoppedAt: Date | null;
  nextExpiry: { points: number; expiresAt: Date } | null;
}

/** Null when the customer is not the merchant's, or has no order at a store in `scope`. */
export async function getCustomer(
  db: CrmConn,
  merchantId: string,
  customerId: string,
  now = new Date(),
  scope: StoreScope = null,
  /** "masked" for staff who may only read CRM (#550): identities leave this function masked. */
  contact: ContactView = "full",
): Promise<CustomerDetail | null> {
  const row = await db
    .selectFrom("crm_customers as c")
    .leftJoin("crm_tiers as t", "t.id", "c.tier_id")
    .selectAll("c")
    .select(["t.name as tier_name", "t.color as tier_color", "t.rank as tier_rank", "t.earn_multiplier"])
    .where("c.merchant_id", "=", merchantId)
    .where("c.id", "=", customerId)
    .where(customerInScope(scope))
    .executeTakeFirst();
  if (!row) return null;
  const program = await ensureProgram(db, merchantId);
  const since = windowStart(now, program.tierWindowMonths);
  const [identities, consents, spendRow, next, expiry] = await Promise.all([
    db
      .selectFrom("crm_identities")
      .select(["id", "kind", "value", "verified_at"])
      .where("merchant_id", "=", merchantId)
      .where("customer_id", "=", customerId)
      .orderBy("kind", "desc")
      .orderBy("created_at")
      .execute(),
    db
      .selectFrom("crm_current_consents")
      .select(["channel", "purpose", "granted", "source", "recorded_at"])
      .where("merchant_id", "=", merchantId)
      .where("customer_id", "=", customerId)
      .execute(),
    db
      .selectFrom("crm_orders")
      .select(sql<string>`coalesce(sum(counted_spend), 0)`.as("spend"))
      .where("merchant_id", "=", merchantId)
      .where("customer_id", "=", customerId)
      .where("ordered_at", ">=", since)
      .executeTakeFirstOrThrow(),
    db
      .selectFrom("crm_tiers")
      .select(["name", "min_spend", "color"])
      .where("merchant_id", "=", merchantId)
      .where("rank", ">", row.tier_rank ?? -1)
      .orderBy("rank")
      .limit(1)
      .executeTakeFirst(),
    db
      .selectFrom("crm_point_lots")
      .select(["expires_at", sql<string>`sum(points_remaining)`.as("points")])
      .where("merchant_id", "=", merchantId)
      .where("customer_id", "=", customerId)
      .where("points_remaining", ">", 0)
      .groupBy("expires_at")
      .orderBy("expires_at")
      .limit(1)
      .executeTakeFirst(),
  ]);
  const balance = toInt(row.points_balance);
  return {
    id: row.id,
    name: row.full_name,
    birthDate: row.birth_date ? toDateString(row.birth_date) : null,
    status: row.status,
    isTest: row.is_test,
    createdAt: row.created_at,
    tier: row.tier_id
      ? { id: row.tier_id, name: row.tier_name!, color: row.tier_color!, rank: row.tier_rank!, earnMultiplier: Number(row.earn_multiplier) }
      : null,
    nextTier: next ? { name: next.name, minSpend: toInt(next.min_spend), color: next.color } : null,
    windowSpend: toInt(spendRow.spend),
    pointsBalance: balance,
    pointsValue: balance * program.pointValue,
    orderCount: row.order_count,
    totalSpent: toInt(row.total_spent),
    firstOrderAt: row.first_order_at,
    lastOrderAt: row.last_order_at,
    identities: identities.map((i) => ({
      id: i.id,
      kind: i.kind as "phone" | "email",
      value: contact === "full" ? i.value : i.kind === "phone" ? maskStaffPhone(i.value) : maskStaffEmail(i.value),
      verifiedAt: i.verified_at,
    })),
    consents: consents
      .filter((c) => c.purpose === "marketing")
      .map((c) => ({
        channel: c.channel as ConsentChannel,
        granted: Boolean(c.granted),
        source: c.source!,
        recordedAt: c.recorded_at!,
      })),
    accountStoppedAt: consents.find((c) => c.purpose === "account" && c.channel === "whatsapp" && !c.granted)?.recorded_at ?? null,
    nextExpiry: expiry ? { points: toInt(expiry.points), expiresAt: expiry.expires_at } : null,
  };
}

function toDateString(value: Date | string): string {
  if (typeof value === "string") return value.slice(0, 10);
  const y = value.getFullYear();
  const m = String(value.getMonth() + 1).padStart(2, "0");
  const d = String(value.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

export interface ProfileInput {
  name: string | null;
  birthDate: string | null;
}

/** Saves the name and birthday; says whether the birthday changed, which is what suggestions count. */
export async function updateProfile(db: CrmConn, merchantId: string, customerId: string, input: ProfileInput): Promise<{ birthDateChanged: boolean }> {
  const name = input.name?.trim() || null;
  if (name && name.length > 80) throw new CrmError("Nama maksimal 80 karakter.");
  let birthDate: string | null = null;
  if (input.birthDate) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(input.birthDate)) throw new CrmError("Tanggal lahir tidak valid.");
    const parsed = new Date(`${input.birthDate}T00:00:00Z`);
    const year = parsed.getUTCFullYear();
    if (Number.isNaN(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== input.birthDate || year < 1900 || parsed > new Date()) {
      throw new CrmError("Tanggal lahir tidak valid.");
    }
    birthDate = input.birthDate;
  }
  const before = await db
    .selectFrom("crm_customers")
    .select("birth_date")
    .where("merchant_id", "=", merchantId)
    .where("id", "=", customerId)
    .executeTakeFirst();
  const result = await db
    .updateTable("crm_customers")
    .set({ full_name: name, birth_date: birthDate, updated_at: new Date() })
    .where("merchant_id", "=", merchantId)
    .where("id", "=", customerId)
    .where("status", "=", "active")
    .executeTakeFirst();
  if (Number(result.numUpdatedRows) === 0) throw new CrmError("Pelanggan tidak ditemukan.", "not_found");
  const old = before?.birth_date ? toDateString(before.birth_date) : null;
  return { birthDateChanged: old !== birthDate };
}

/**
 * Marks a phone number or email as verified (after an OTP or a member QR scan). A full stamp card that
 * waited for it is issued only while the reward is on sale (`rewardOnSale`, crm-bridge
 * `stampRewardOnSale`, T-31): required, so no caller can skip the check.
 */
export async function markVerified(db: CrmConn, merchantId: string, customerId: string, kind: "phone" | "email", now: Date, rewardOnSale: RewardOnSale) {
  await db
    .updateTable("crm_identities")
    .set({ verified_at: now })
    .where("merchant_id", "=", merchantId)
    .where("customer_id", "=", customerId)
    .where("kind", "=", kind)
    .where("verified_at", "is", null)
    .execute();
  // A full stamp card that waited for a verified number is issued now (ADR-075).
  await fillStampCardsAfterVerification(db, merchantId, customerId, now, rewardOnSale);
}

export async function isVerified(db: CrmConn, merchantId: string, customerId: string): Promise<boolean> {
  const row = await db
    .selectFrom("crm_identities")
    .select("id")
    .where("merchant_id", "=", merchantId)
    .where("customer_id", "=", customerId)
    .where("verified_at", "is not", null)
    .executeTakeFirst();
  return Boolean(row);
}

/**
 * Erases a customer's personal data on request (UU PDP): name, birth date, phone numbers and emails
 * go, consent withdrawals are recorded, open points are removed and vouchers voided. Orders stay for
 * the merchant's sales figures, without anything that identifies the person.
 */
/** `erasedBy` is the staff membership, or null for a platform admin. */
export async function eraseCustomer(db: CrmConn, merchantId: string, customerId: string, erasedBy: string | null, now = new Date()) {
  await inTransaction(db, async (trx) => {
    const row = await trx
      .selectFrom("crm_customers")
      .select("status")
      .where("merchant_id", "=", merchantId)
      .where("id", "=", customerId)
      .forUpdate()
      .executeTakeFirst();
    if (!row || row.status !== "active") throw new CrmError("Pelanggan tidak ditemukan.", "not_found");
    // Keep only a salted hash of each phone, so the same number cannot come back as a profile (#624).
    const phones = await trx
      .selectFrom("crm_identities")
      .select("value")
      .where("merchant_id", "=", merchantId)
      .where("customer_id", "=", customerId)
      .where("kind", "=", "phone")
      .execute();
    await markPhonesErased(trx, merchantId, phones.map((p) => p.value), now);
    // Guest sessions and spent verification codes keep the raw number only to sign the guest in, so they
    // go with the profile (ADR-109, #748). A code still open stays until it expires: Counter may be
    // checking it right now, and the daily purge removes it. Orders and table bills keep only the last four digits of the number.
    if (phones.length > 0) {
      const numbers = phones.map((p) => p.value);
      await trx.deleteFrom("crm_guest_sessions").where("merchant_id", "=", merchantId).where("phone", "in", numbers).execute();
      await trx
        .deleteFrom("crm_phone_otps")
        .where("merchant_id", "=", merchantId)
        .where("phone", "in", numbers)
        .where((eb) => eb.or([eb("consumed_at", "is not", null), eb("expires_at", "<=", now)]))
        .execute();
    }
    // Orders and table bills keep the number for the till, the receipts and the books, but only its last four digits
    // remain (owner, 2026-11-07, #748). A masked value is not a valid number, so Counter cannot send a bill struk to it.
    if (phones.length > 0) {
      const numbers = sql.join(phones.map((p) => p.value));
      await sql`update orders set customer_phone = '****' || right(customer_phone, 4) where merchant_id = ${merchantId} and customer_phone in (${numbers})`.execute(trx);
      await sql`
        update table_sessions set customer_phone = '****' || right(customer_phone, 4)
        where customer_phone in (${numbers}) and store_id in (select id from stores where merchant_id = ${merchantId})
      `.execute(trx);
    }
    await trx.deleteFrom("crm_identities").where("merchant_id", "=", merchantId).where("customer_id", "=", customerId).execute();
    await trx.deleteFrom("crm_member_tokens").where("merchant_id", "=", merchantId).where("customer_id", "=", customerId).execute();
    // Email requests from Poin saya hold the address typed (#630); the consent rows stay as the record.
    await trx.deleteFrom("crm_email_optins").where("merchant_id", "=", merchantId).where("customer_id", "=", customerId).execute();
    await trx.deleteFrom("crm_customer_affinities").where("merchant_id", "=", merchantId).where("customer_id", "=", customerId).execute();
    await trx.deleteFrom("crm_segment_members").where("merchant_id", "=", merchantId).where("customer_id", "=", customerId).execute();
    for (const channel of ["whatsapp", "email"] as const) {
      await recordConsent(trx, merchantId, customerId, channel, false, "studio", erasedBy, now);
    }
    await trx
      .updateTable("crm_vouchers")
      .set({ status: "void" })
      .where("merchant_id", "=", merchantId)
      .where("customer_id", "=", customerId)
      .where("status", "=", "active")
      .execute();
    // Nothing queued goes out to an erased person; what was sent keeps no address or text.
    await trx
      .updateTable("crm_messages")
      .set({ status: "suppressed", suppressed_reason: "customer_erased" satisfies SuppressedReason })
      .where("merchant_id", "=", merchantId)
      .where("customer_id", "=", customerId)
      .where("status", "=", "queued")
      .execute();
    await trx.updateTable("crm_messages").set({ to_address: null, body: null }).where("merchant_id", "=", merchantId).where("customer_id", "=", customerId).execute();
    await trx.updateTable("crm_point_lots").set({ points_remaining: 0 }).where("merchant_id", "=", merchantId).where("customer_id", "=", customerId).execute();
    await trx
      .updateTable("crm_customers")
      .set({ status: "erased", full_name: null, birth_date: null, points_balance: 0, tier_id: null, updated_at: now })
      .where("merchant_id", "=", merchantId)
      .where("id", "=", customerId)
      .execute();
  });
}
