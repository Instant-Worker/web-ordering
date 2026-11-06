import { sql, type ExpressionBuilder, type Expression, type SqlBool } from "kysely";
import type { CrmTables, CrmConn } from "./db";
import { inTransaction, toInt } from "./db";
import { CrmError } from "./errors";
import { checkKnownIds, customerInScope, type StoreScope } from "./scope";
import { localDate } from "./time";

/**
 * Who a segment contains. Every rule is optional and all given rules must hold. Stored as JSON on
 * the segment and turned into SQL here, so a segment always means the same thing wherever it is used.
 */
export interface SegmentRules {
  /** Ordered at least once in the last N days. */
  orderedWithinDays?: number;
  /** No order in the last N days (customers who never ordered are included). */
  inactiveForDays?: number;
  minOrders?: number;
  maxOrders?: number;
  minSpent?: number;
  minPoints?: number;
  tierIds?: string[];
  /** Ever bought one of these dishes. */
  boughtDishIds?: string[];
  /** Ordered at one of these stores. */
  storeIds?: string[];
  /** Ordered through one of these sources (web, qr_table, kiosk ...). */
  sources?: string[];
  /** Birthday in this month (1-12). */
  birthdayMonth?: number;
  /**
   * Birthday in the Jakarta month of the clock the rule is read at: the count's and the send's, so
   * "Ulang tahun bulan ini" booked for next month greets next month's birthdays (review 5588763881).
   */
  birthdayThisMonth?: true;
  /** Birthday from today through the next N days, in Jakarta's calendar (0-31; ready suggestions, #400). */
  birthdayWithinDays?: number;
  /** Has points that expire within the next N days (1-90; ready suggestions, #400). */
  pointsExpiringWithinDays?: number;
  /** Joined in the last N days. */
  joinedWithinDays?: number;
  /** Agreed to marketing on this channel. */
  consentChannel?: "whatsapp" | "email";
}

export interface SegmentPreset {
  key: string;
  name: string;
  description: string;
  rules: SegmentRules;
}

/** Ready-made segments from the RFM idea (recency, frequency, spend), shown in Studio as a starting point. */
export const SEGMENT_PRESETS: readonly SegmentPreset[] = [
  { key: "new", name: "Pelanggan baru", description: "Bergabung 30 hari terakhir dan baru memesan sekali.", rules: { joinedWithinDays: 30, maxOrders: 1 } },
  { key: "loyal", name: "Pelanggan setia", description: "Minimal 5 pesanan dan masih memesan 30 hari terakhir.", rules: { minOrders: 5, orderedWithinDays: 30 } },
  {
    key: "at_risk",
    name: "Hampir hilang",
    description: "Pernah memesan minimal 2 kali, tapi tidak memesan 30 hari terakhir.",
    rules: { minOrders: 2, inactiveForDays: 30, orderedWithinDays: 90 },
  },
  { key: "lost", name: "Sudah lama tidak datang", description: "Tidak memesan 90 hari terakhir.", rules: { minOrders: 1, inactiveForDays: 90 } },
  { key: "big_spender", name: "Belanja besar", description: "Total belanja minimal Rp1.000.000.", rules: { minSpent: 1_000_000 } },
  { key: "kiosk", name: "Pengguna kiosk", description: "Pernah memesan lewat kiosk.", rules: { sources: ["kiosk"] } },
];

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const SOURCES = ["web", "qr_table", "kiosk", "console", "aggregator", "pos", "whatsapp"];

/** Reads rules from untrusted JSON, dropping anything unknown and refusing values that make no sense. */
export function parseSegmentRules(input: unknown): SegmentRules {
  if (!input || typeof input !== "object" || Array.isArray(input)) return {};
  const raw = input as Record<string, unknown>;
  const rules: SegmentRules = {};
  const count = (key: keyof SegmentRules, max: number) => {
    const value = raw[key];
    if (value === undefined || value === null || value === "") return;
    const n = Number(value);
    if (!Number.isInteger(n) || n < 0 || n > max) throw new CrmError(`Nilai aturan "${key}" tidak valid.`);
    (rules as Record<string, number>)[key] = n;
  };
  count("orderedWithinDays", 3650);
  count("inactiveForDays", 3650);
  count("minOrders", 100_000);
  count("maxOrders", 100_000);
  count("minSpent", 10_000_000_000);
  count("minPoints", 100_000_000);
  count("joinedWithinDays", 3650);
  count("birthdayMonth", 12);
  count("birthdayWithinDays", 31);
  count("pointsExpiringWithinDays", 90);
  if (rules.pointsExpiringWithinDays === 0) throw new CrmError("Poin hangus dalam 1 sampai 90 hari.");
  if (rules.birthdayMonth === 0) throw new CrmError("Bulan ulang tahun 1 sampai 12.");
  const ids = (key: "tierIds" | "boughtDishIds" | "storeIds") => {
    const value = raw[key];
    if (!Array.isArray(value) || value.length === 0) return;
    if (value.length > 200 || !value.every((v) => typeof v === "string" && UUID.test(v))) throw new CrmError("Pilihan aturan tidak valid.");
    rules[key] = [...new Set(value as string[])];
  };
  ids("tierIds");
  ids("boughtDishIds");
  ids("storeIds");
  if (Array.isArray(raw.sources) && raw.sources.length > 0) {
    if (!raw.sources.every((s) => typeof s === "string" && SOURCES.includes(s))) throw new CrmError("Sumber pesanan tidak valid.");
    rules.sources = [...new Set(raw.sources as string[])];
  }
  if (raw.consentChannel === "whatsapp" || raw.consentChannel === "email") rules.consentChannel = raw.consentChannel;
  if (raw.birthdayThisMonth === true) rules.birthdayThisMonth = true;
  if (rules.minOrders !== undefined && rules.maxOrders !== undefined && rules.minOrders > rules.maxOrders) {
    throw new CrmError("Minimal pesanan tidak boleh lebih besar dari maksimal pesanan.");
  }
  if (rules.orderedWithinDays !== undefined && rules.inactiveForDays !== undefined && rules.inactiveForDays >= rules.orderedWithinDays) {
    throw new CrmError('"Tidak memesan selama" harus lebih pendek dari "Pernah memesan dalam".');
  }
  return rules;
}

/**
 * The calendar days (month and day) from today through `within` days ahead, in CRM_TIME_ZONE. A
 * 29 February birthday is celebrated on 28 February in a year without one.
 */
export function birthdayDays(now: Date, within: number): { month: number; day: number }[] {
  const days: { month: number; day: number }[] = [];
  const { year, month, day } = localDate(now);
  const start = Date.UTC(year, month - 1, day);
  for (let i = 0; i <= within; i++) {
    const d = new Date(start + i * 86_400_000);
    const m = d.getUTCMonth() + 1;
    const dd = d.getUTCDate();
    days.push({ month: m, day: dd });
    const leap = (y: number) => (y % 4 === 0 && y % 100 !== 0) || y % 400 === 0;
    if (m === 2 && dd === 28 && !leap(d.getUTCFullYear())) days.push({ month: 2, day: 29 });
  }
  return days;
}

type Eb = ExpressionBuilder<CrmTables & { c: CrmTables["crm_customers"] }, "c">;

/**
 * Ids a segment's rules may name: the merchant's tiers, dishes and stores. Checked when staff save a
 * segment, so a rule never points at another merchant's data.
 */
export interface KnownSegmentIds {
  tierIds: ReadonlySet<string>;
  dishIds: ReadonlySet<string>;
  storeIds: ReadonlySet<string>;
}

export function checkSegmentIds(rules: SegmentRules, known: KnownSegmentIds): void {
  checkKnownIds(rules.tierIds, known.tierIds, "Level yang dipilih tidak ditemukan. Muat ulang halaman.");
  checkKnownIds(rules.boughtDishIds, known.dishIds, "Menu yang dipilih tidak ditemukan. Muat ulang halaman.");
  checkKnownIds(rules.storeIds, known.storeIds, "Cabang yang dipilih tidak ditemukan. Muat ulang halaman.");
}

/**
 * The WHERE clause for a segment over `crm_customers as c`. A `scope` further limits it to customers
 * who ordered at one of those stores, for staff who manage only some stores. A segment holds real
 * customers only; `tests` asks for the owner's test customers who match instead (ADR-079).
 */
export function segmentCondition(rules: SegmentRules, merchantId: string, now: Date, scope: StoreScope = null, tests: boolean | null = false) {
  return (eb: Eb): Expression<SqlBool> => {
    const days = (n: number) => new Date(now.getTime() - n * 86_400_000);
    const parts: Expression<SqlBool>[] = [eb("c.merchant_id", "=", merchantId), eb("c.status", "=", "active")];
    // Guests only by default; the owner's test customers only, or (null) both, for a send (ADR-079).
    if (tests !== null) parts.push(eb("c.is_test", "=", tests));
    if (scope) parts.push(customerInScope(scope)(eb));
    if (rules.orderedWithinDays !== undefined) parts.push(eb("c.last_order_at", ">=", days(rules.orderedWithinDays)));
    if (rules.inactiveForDays !== undefined) {
      parts.push(eb.or([eb("c.last_order_at", "is", null), eb("c.last_order_at", "<", days(rules.inactiveForDays))]));
    }
    if (rules.minOrders !== undefined) parts.push(eb("c.order_count", ">=", rules.minOrders));
    if (rules.maxOrders !== undefined) parts.push(eb("c.order_count", "<=", rules.maxOrders));
    if (rules.minSpent !== undefined) parts.push(eb("c.total_spent", ">=", String(rules.minSpent)));
    if (rules.minPoints !== undefined) parts.push(eb("c.points_balance", ">=", String(rules.minPoints)));
    if (rules.tierIds?.length) parts.push(eb("c.tier_id", "in", rules.tierIds));
    if (rules.joinedWithinDays !== undefined) parts.push(eb("c.created_at", ">=", days(rules.joinedWithinDays)));
    if (rules.birthdayMonth !== undefined) parts.push(eb(sql`extract(month from c.birth_date)`, "=", rules.birthdayMonth));
    if (rules.birthdayThisMonth) parts.push(eb(sql`extract(month from c.birth_date)`, "=", localDate(now).month));
    if (rules.birthdayWithinDays !== undefined) {
      const days = birthdayDays(now, rules.birthdayWithinDays);
      parts.push(
        eb.or(days.map(({ month, day }) => eb.and([eb(sql`extract(month from c.birth_date)`, "=", month), eb(sql`extract(day from c.birth_date)`, "=", day)]))),
      );
    }
    if (rules.pointsExpiringWithinDays !== undefined) {
      parts.push(
        eb.exists(
          eb
            .selectFrom("crm_point_lots as l")
            .select(sql`1`.as("one"))
            .where("l.merchant_id", "=", merchantId)
            .whereRef("l.customer_id", "=", "c.id")
            .where("l.points_remaining", ">", 0)
            .where("l.expires_at", ">", now)
            .where("l.expires_at", "<=", new Date(now.getTime() + rules.pointsExpiringWithinDays * 86_400_000)),
        ),
      );
    }
    if (rules.boughtDishIds?.length || rules.storeIds?.length || rules.sources?.length) {
      parts.push(
        eb.exists(
          eb
            .selectFrom("crm_orders as o")
            .select(sql`1`.as("one"))
            .whereRef("o.customer_id", "=", "c.id")
            .where("o.counted_spend", ">", "0")
            .$if(Boolean(rules.storeIds?.length), (q) => q.where("o.store_id", "in", rules.storeIds!))
            .$if(Boolean(rules.sources?.length), (q) => q.where("o.source", "in", rules.sources!))
            .$if(Boolean(rules.boughtDishIds?.length), (q) =>
              q.where((inner) =>
                inner.exists(
                  inner
                    .selectFrom("crm_order_items as oi")
                    .select(sql`1`.as("one"))
                    .whereRef("oi.crm_order_id", "=", "o.id")
                    .where("oi.dish_id", "in", rules.boughtDishIds!),
                ),
              ),
            ),
        ),
      );
    }
    if (rules.consentChannel) {
      parts.push(
        eb.exists(
          eb
            .selectFrom("crm_current_consents as cc")
            .select(sql`1`.as("one"))
            .whereRef("cc.customer_id", "=", "c.id")
            .where("cc.channel", "=", rules.consentChannel)
            .where("cc.purpose", "=", "marketing")
            .where("cc.granted", "=", true),
        ),
      );
    }
    return eb.and(parts);
  };
}

export async function countSegment(db: CrmConn, merchantId: string, rules: SegmentRules, now = new Date(), scope: StoreScope = null): Promise<number> {
  const row = await db
    .selectFrom("crm_customers as c")
    .select((eb) => eb.fn.countAll<string>().as("count"))
    .where(segmentCondition(rules, merchantId, now, scope))
    .executeTakeFirstOrThrow();
  return toInt(row.count);
}

export interface SegmentSummary {
  id: string;
  name: string;
  description: string | null;
  rules: SegmentRules;
  memberCount: number;
  refreshedAt: Date | null;
}

export async function listSegments(db: CrmConn, merchantId: string): Promise<SegmentSummary[]> {
  // A group made for one promo stays with that promo and is not offered again (ADR-069).
  const rows = await db.selectFrom("crm_segments").selectAll().where("merchant_id", "=", merchantId).where("is_one_off", "=", false).orderBy("name").execute();
  return rows.map((row) => ({
    id: row.id,
    name: row.name,
    description: row.description,
    rules: parseSegmentRules(row.rules),
    memberCount: row.member_count,
    refreshedAt: row.refreshed_at,
  }));
}

export async function getSegment(db: CrmConn, merchantId: string, segmentId: string): Promise<SegmentSummary | null> {
  const row = await db
    .selectFrom("crm_segments")
    .selectAll()
    .where("merchant_id", "=", merchantId)
    .where("id", "=", segmentId)
    .executeTakeFirst();
  return row
    ? { id: row.id, name: row.name, description: row.description, rules: parseSegmentRules(row.rules), memberCount: row.member_count, refreshedAt: row.refreshed_at }
    : null;
}

export async function saveSegment(
  db: CrmConn,
  merchantId: string,
  id: string | null,
  input: { name: string; description: string | null; rules: SegmentRules; /** Made for one promo; hidden from the list (ADR-069). New rows only. */ oneOff?: boolean },
  now = new Date(),
  known?: KnownSegmentIds,
): Promise<string> {
  const name = input.name.trim();
  if (!name || name.length > 80) throw new CrmError("Nama kelompok pelanggan wajib diisi, maksimal 80 karakter.");
  const rules = parseSegmentRules(input.rules);
  if (known) checkSegmentIds(rules, known);
  try {
    const segmentId = id
      ? (
          await db
            .updateTable("crm_segments")
            .set({ name, description: input.description?.trim() || null, rules: JSON.stringify(rules), updated_at: now })
            .where("merchant_id", "=", merchantId)
            .where("id", "=", id)
            .returning("id")
            .executeTakeFirst()
        )?.id
      : (
          await db
            .insertInto("crm_segments")
            .values({ merchant_id: merchantId, name, description: input.description?.trim() || null, rules: JSON.stringify(rules), is_one_off: input.oneOff ?? false })
            .returning("id")
            .executeTakeFirstOrThrow()
        ).id;
    if (!segmentId) throw new CrmError("Kelompok pelanggan tidak ditemukan.", "not_found");
    await refreshSegment(db, merchantId, segmentId, now);
    return segmentId;
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "23505") throw new CrmError("Nama kelompok pelanggan ini sudah dipakai.");
    throw error;
  }
}

export async function deleteSegment(db: CrmConn, merchantId: string, segmentId: string): Promise<void> {
  const used = await db
    .selectFrom("crm_campaigns")
    .select("id")
    .where("merchant_id", "=", merchantId)
    .where("segment_id", "=", segmentId)
    .executeTakeFirst();
  if (used) throw new CrmError("Kelompok pelanggan ini dipakai promo, jadi tidak bisa dihapus.");
  await db.deleteFrom("crm_segments").where("merchant_id", "=", merchantId).where("id", "=", segmentId).execute();
}

/** Rebuilds the member snapshot a campaign sends to. */
export async function refreshSegment(db: CrmConn, merchantId: string, segmentId: string, now = new Date()): Promise<number> {
  return inTransaction(db, async (trx) => {
    const segment = await trx
      .selectFrom("crm_segments")
      .select("rules")
      .where("merchant_id", "=", merchantId)
      .where("id", "=", segmentId)
      .forUpdate()
      .executeTakeFirst();
    if (!segment) throw new CrmError("Kelompok pelanggan tidak ditemukan.", "not_found");
    const rules = parseSegmentRules(segment.rules);
    await trx.deleteFrom("crm_segment_members").where("merchant_id", "=", merchantId).where("segment_id", "=", segmentId).execute();
    await trx
      .insertInto("crm_segment_members")
      .columns(["merchant_id", "segment_id", "customer_id"])
      .expression((eb) =>
        eb
          .selectFrom("crm_customers as c")
          .select(["c.merchant_id", sql<string>`${segmentId}::uuid`.as("segment_id"), "c.id"])
          .where(segmentCondition(rules, merchantId, now)),
      )
      .execute();
    const count = await trx
      .selectFrom("crm_segment_members")
      .select((eb) => eb.fn.countAll<string>().as("count"))
      .where("merchant_id", "=", merchantId)
      .where("segment_id", "=", segmentId)
      .executeTakeFirstOrThrow();
    await trx
      .updateTable("crm_segments")
      .set({ member_count: toInt(count.count), refreshed_at: now })
      .where("id", "=", segmentId)
      .execute();
    return toInt(count.count);
  });
}

/** A short sample of members, for the segment page; with a scope, only customers of those stores. */
export async function sampleSegment(db: CrmConn, merchantId: string, rules: SegmentRules, now = new Date(), limit = 8, scope: StoreScope = null) {
  const rows = await db
    .selectFrom("crm_customers as c")
    .select(["c.id", "c.full_name", "c.order_count", "c.total_spent", "c.last_order_at"])
    .where(segmentCondition(rules, merchantId, now, scope))
    .orderBy("c.total_spent", "desc")
    .limit(limit)
    .execute();
  return rows.map((row) => ({
    id: row.id,
    name: row.full_name,
    orderCount: row.order_count,
    totalSpent: toInt(row.total_spent),
    lastOrderAt: row.last_order_at,
  }));
}
