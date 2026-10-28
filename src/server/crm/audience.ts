import { sql } from "kysely";
import type { CrmConn } from "./db";
import { chainHoldoutIds, sendAgainSkips } from "./messaging";
import { drawHoldout, eligibleCustomerIds } from "./holdout";
import { segmentCondition, type SegmentRules } from "./segments";

/**
 * Who a promo reaches. Used for the screens' counts, the "Kirim lagi" toast, and the refusal of a
 * promo to nobody (QA re-smoke of #511, R4), so the number on the button and the check agree.
 */

export interface AudienceOptions {
  purpose: "marketing" | "transactional";
  /** The send's channel, always named (Hermes on #609): an email send is counted on email addresses and consent. */
  channel: "whatsapp" | "email";
  /** Days of the promo cap; 0 or less switches it off. Ignored for account messages. */
  capDays: number;
  holdoutPercent: number;
  /** Kept for callers; the count no longer depends on it, since the group's size is fixed (#587 item 5). */
  seed: string;
  /** Left out before the control group is drawn ("Kirim lagi" skips who came back or holds the voucher). */
  exclude?: ReadonlySet<string>;
  /** A "Kirim lagi" keeps its source's comparison group: these people, where still eligible. */
  heldOutIds?: ReadonlySet<string>;
  /**
   * The owner's test customers who match are counted (ADR-079), outside the comparison group, since the
   * send queues them too; false only for the daily suggestions, which a test customer must never raise.
   */
  testCustomers?: boolean;
}

/**
 * What a send again of `sourceCampaignId` leaves out and keeps back (#593 review): who the chain
 * brought back or still holds its voucher, and the chain's comparison group.
 */
export async function sendAgainOptions(db: CrmConn, merchantId: string, sourceCampaignId: string, now: Date): Promise<{ exclude: Set<string>; heldOutIds: Set<string> }> {
  const [exclude, heldOutIds] = await Promise.all([sendAgainSkips(db, merchantId, sourceCampaignId, now), chainHoldoutIds(db, merchantId, sourceCampaignId)]);
  return { exclude, heldOutIds };
}

/**
 * How many customers a send to `rules` reaches on `channel`, and how many
 * the comparison group keeps back: the same filters `enqueueMessage` applies, and the same group size
 * the send draws (`holdoutSize`, none under 20 people). The draw itself happens once, at send
 * (`runDueCampaigns`), so the number on the screen does not change each time it is opened (#587 item 5).
 */
export async function promoAudience(
  db: CrmConn,
  merchantId: string,
  rules: SegmentRules,
  now: Date,
  options: AudienceOptions,
): Promise<{ audience: number; heldOut: number }> {
  const [kept, tests] = await Promise.all([
    eligibleCustomerIds(db, merchantId, rules, now, options),
    options.testCustomers !== false ? eligibleCustomerIds(db, merchantId, rules, now, { ...options, tests: true }) : [],
  ]);
  const heldOut = drawHoldout(options.seed, kept, options.holdoutPercent, options.heldOutIds).size;
  return { audience: kept.length - heldOut + tests.length, heldOut };
}

/**
 * Customers of `rules` with a number who never agreed to receive promos by WhatsApp: the people a
 * promo leaves out before any other filter. The promo screen names them, so "Semua · 0" is not a dead
 * end for a new merchant whose guests were never asked (#544 point 10).
 */
export async function withoutPromoConsent(db: CrmConn, merchantId: string, rules: SegmentRules, now: Date): Promise<number> {
  const row = await db
    .selectFrom("crm_customers as c")
    .select((eb) => eb.fn.countAll<string>().as("n"))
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
    .where((eb) =>
      eb.not(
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
    .executeTakeFirstOrThrow();
  return Number(row.n);
}
