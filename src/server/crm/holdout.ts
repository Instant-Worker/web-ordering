import { createHash } from "node:crypto";
import { sql } from "kysely";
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

export interface EligibleOptions {
  purpose: "marketing" | "transactional";
  /** The channel the send goes by: a number and WhatsApp consent, or an email address and email consent. Always named. */
  channel: "whatsapp" | "email";
  /** Days of the promo cap; 0 or less switches it off. Ignored for account messages. */
  capDays: number;
  /** Left out before the comparison group is drawn ("Kirim lagi" skips who came back or holds the voucher). */
  exclude?: ReadonlySet<string>;
  /** The owner's test customers who match instead of real ones (ADR-079); never drawn into a comparison group. */
  tests?: boolean;
}

/**
 * The customers a send to `rules` can reach: the filters `enqueueMessage` applies. An active customer
 * with an address on the channel (a number for WhatsApp, an email for email), that channel's marketing
 * consent for a promo, and no promo within the cap. An email address blocked after a bounce is not
 * read here, so an email count can be a little high, never low; so can a test customer's, whose
 * address the test list is checked against only at delivery.
 */
export async function eligibleCustomerIds(db: CrmConn, merchantId: string, rules: SegmentRules, now: Date, options: EligibleOptions): Promise<string[]> {
  const marketing = options.purpose === "marketing";
  const channel = options.channel;
  const since = new Date(now.getTime() - Math.max(0, options.capDays) * 86_400_000);
  const rows = await db
    .selectFrom("crm_customers as c")
    .select("c.id")
    .where(segmentCondition(rules, merchantId, now, null, options.tests ?? false))
    .where((eb) =>
      eb.exists(
        eb
          .selectFrom("crm_identities as i")
          .select(sql`1`.as("one"))
          .where("i.merchant_id", "=", merchantId)
          .whereRef("i.customer_id", "=", "c.id")
          .where("i.kind", "=", channel === "email" ? "email" : "phone"),
      ),
    )
    .$if(marketing, (q) =>
      q.where((eb) =>
        eb.exists(
          eb
            .selectFrom("crm_current_consents as cc")
            .select(sql`1`.as("one"))
            .whereRef("cc.customer_id", "=", "c.id")
            .where("cc.channel", "=", channel)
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
  return rows.map((r) => r.id).filter((id) => !options.exclude?.has(id));
}
