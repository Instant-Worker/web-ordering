import { createHash } from "node:crypto";
import { sql, type SqlBool } from "kysely";
import { HOLDOUT_MIN_GROUP } from "@/lib/crm/promo-copy";
import type { CrmConn } from "./db";
import { segmentCondition, type SegmentRules } from "./segments";

/**
 * The comparison group of a promo (#587 item 5, PM decision): drawn once, when the promo starts
 * sending, with exactly `holdoutSize` people, so the count on the promo screen is the count that goes
 * out however often the screen is opened. A group under HOLDOUT_MIN_GROUP people has no comparison
 * group: everyone gets the promo, since a handful of people measures nothing.
 */
export { HOLDOUT_MIN_GROUP };

/** How many of `eligible` people the comparison group keeps back. */
export function holdoutSize(eligible: number, percent: number): number {
  if (percent <= 0 || eligible < HOLDOUT_MIN_GROUP) return 0;
  return Math.floor((eligible * percent) / 100);
}

/** Stable per customer and seed: the order the draw takes people in. */
function rank(seed: string, customerId: string): string {
  return createHash("sha256").update(`${seed}:${customerId}`).digest("hex");
}

/**
 * The comparison group of `eligible`: the `holdoutSize` people who rank first for `seed`. A "Kirim
 * lagi" passes its source's group as `carried` and keeps those people back, where still eligible, so
 * both sends are measured against the same people.
 */
export function drawHoldout(seed: string, eligible: readonly string[], percent: number, carried?: ReadonlySet<string>): Set<string> {
  if (percent <= 0) return new Set();
  // The source was drawn from its own group of 20 or more; its people stay back, however few remain.
  if (carried) return new Set(eligible.filter((id) => carried.has(id)));
  if (eligible.length < HOLDOUT_MIN_GROUP) return new Set();
  const size = holdoutSize(eligible.length, percent);
  if (!size) return new Set();
  const ranked = [...eligible].sort((a, b) => {
    const ra = rank(seed, a);
    const rb = rank(seed, b);
    return ra < rb ? -1 : ra > rb ? 1 : a < b ? -1 : 1;
  });
  return new Set(ranked.slice(0, size));
}

/** How a send reaches people; "both" is "WhatsApp dan email" in one send (#540, ADR-086). */
export type SendChannel = "whatsapp" | "email" | "both";

export interface EligibleOptions {
  purpose: "marketing" | "transactional";
  /**
   * The channel the send goes by: a number and WhatsApp consent, or an email address and email consent.
   * Always named. "both" reaches a person who can get either, so each person counts once.
   */
  channel: SendChannel;
  /** Days of the promo cap; 0 or less switches it off. Ignored for account messages. */
  capDays: number;
  /** Left out before the comparison group is drawn ("Kirim lagi" skips who came back or holds the voucher). */
  exclude?: ReadonlySet<string>;
  /**
   * The owner's test customers who match instead of real ones (ADR-079), or "both" for
   * `eligibleWithTests`; never drawn into a comparison group, and never under the promo cap.
   */
  tests?: boolean | "both";
}

/**
 * SQL on `crm_customers as c`: the address `enqueueMessage` picks for an email (the newest confirmed,
 * else the newest) exists, is confirmed for a promo unless the customer is a test customer (ADR-082),
 * and is not suppressed: a hard bounce stops every email, a complaint stops promos (#535). The hash is
 * `addressHash`'s, made in SQL.
 */
function emailReachable(merchantId: string, marketing: boolean) {
  return sql<SqlBool>`EXISTS (
    SELECT 1 FROM (
      SELECT i.value, i.verified_at FROM crm_identities i
      WHERE i.merchant_id = ${merchantId} AND i.customer_id = c.id AND i.kind = 'email'
      ORDER BY i.verified_at IS NULL, i.verified_at DESC, i.created_at DESC
      LIMIT 1
    ) a
    WHERE (a.verified_at IS NOT NULL OR c.is_test OR NOT ${marketing})
      AND NOT EXISTS (
        SELECT 1 FROM crm_email_suppressions s
        WHERE s.merchant_id = ${merchantId}
          AND s.address_hash = encode(sha256(convert_to(lower(btrim(a.value)), 'UTF8')), 'hex')
          AND (s.reason = 'hard_bounce' OR (${marketing} AND s.reason = 'complaint'))
      )
  )`;
}

/**
 * The customers a send to `rules` can reach: the filters `enqueueMessage` applies. An active customer
 * with an address on the channel (a number for WhatsApp; for email the address `emailReachable` reads),
 * that channel's marketing consent for a promo, and no promo within the cap. A test customer's count
 * can be a little high: its address is checked against the test list only at delivery.
 */
export async function eligibleCustomerIds(db: CrmConn, merchantId: string, rules: SegmentRules, now: Date, options: EligibleOptions): Promise<string[]> {
  return (await eligibleRows(db, merchantId, rules, now, options)).map((r) => r.id);
}

/** Guests and the owner's test customers a send reaches, read in one query and split (ADR-079). */
export async function eligibleWithTests(db: CrmConn, merchantId: string, rules: SegmentRules, now: Date, options: EligibleOptions): Promise<{ real: string[]; tests: string[] }> {
  const rows = await eligibleRows(db, merchantId, rules, now, { ...options, tests: "both" });
  return { real: rows.filter((r) => !r.is_test).map((r) => r.id), tests: rows.filter((r) => r.is_test).map((r) => r.id) };
}

async function eligibleRows(db: CrmConn, merchantId: string, rules: SegmentRules, now: Date, options: EligibleOptions): Promise<{ id: string; is_test: boolean }[]> {
  const marketing = options.purpose === "marketing";
  const since = new Date(now.getTime() - Math.max(0, options.capDays) * 86_400_000);
  const channels = options.channel === "both" ? (["whatsapp", "email"] as const) : ([options.channel] as const);
  const rows = await db
    .selectFrom("crm_customers as c")
    .select(["c.id", "c.is_test"])
    .where(segmentCondition(rules, merchantId, now, null, options.tests === "both" ? null : (options.tests ?? false)))
    // Reachable on a channel: its address, and for a promo that channel's own consent.
    .where((eb) =>
      eb.or(
        channels.map((channel) =>
          eb.and([
            channel === "email"
              ? emailReachable(merchantId, marketing)
              : eb.exists(
                  eb
                    .selectFrom("crm_identities as i")
                    .select(sql`1`.as("one"))
                    .where("i.merchant_id", "=", merchantId)
                    .whereRef("i.customer_id", "=", "c.id")
                    .where("i.kind", "=", "phone"),
                ),
            ...(marketing
              ? [
                  eb.exists(
                    eb
                      .selectFrom("crm_current_consents as cc")
                      .select(sql`1`.as("one"))
                      .whereRef("cc.customer_id", "=", "c.id")
                      .where("cc.channel", "=", channel)
                      .where("cc.purpose", "=", "marketing")
                      .where("cc.granted", "=", true),
                  ),
                ]
              : []),
          ]),
        ),
      ),
    )
    .$if(marketing && options.capDays > 0, (q) =>
      q.where((eb) =>
        eb.or([
          // The cap protects guests; a test customer gets every test promo (ADR-079).
          eb("c.is_test", "=", true),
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
        ]),
      ),
    )
    .execute();
  return rows.filter((r) => !options.exclude?.has(r.id));
}
