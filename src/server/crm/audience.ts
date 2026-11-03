import { sql, type ExpressionBuilder } from "kysely";
import type { DB } from "@/server/db/types";
import type { CrmConn } from "./db";
import { chainHoldoutIds, sendAgainSkips } from "./messaging";
import { drawHoldout, eligibleWithTests, type SendChannel } from "./holdout";
import { segmentCondition, type SegmentRules } from "./segments";

/**
 * Who a promo reaches. Used for the screens' counts, the "Kirim lagi" toast, and the refusal of a
 * promo to nobody (QA re-smoke of #511, R4), so the number on the button and the check agree.
 */

export interface AudienceOptions {
  purpose: "marketing" | "transactional";
  /** The send's channel, always named (Hermes on #609): an email send is counted on email addresses and consent. "both": either one, each person once. */
  channel: SendChannel;
  /** Days of the promo cap; 0 or less switches it off. Ignored for account messages. */
  capDays: number;
  holdoutPercent: number;
  /** Kept for callers; the count no longer depends on it, since the group's size is fixed (#587 item 5). */
  seed: string;
  /** Left out before the control group is drawn ("Kirim lagi" skips who came back or holds the voucher). */
  exclude?: ReadonlySet<string>;
  /** A "Kirim lagi" keeps its source's comparison group: these people, where still eligible. */
  heldOutIds?: ReadonlySet<string>;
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
 * For "both" the group is drawn from the people either channel reaches, and `byChannel` says how many
 * of those who get the promo each channel carries (a person with both is in both): "WhatsApp 180,
 * email 95" (#540, ADR-086).
 */
export async function promoAudience(
  db: CrmConn,
  merchantId: string,
  rules: SegmentRules,
  now: Date,
  options: AudienceOptions,
): Promise<{ audience: number; heldOut: number; tests: number; byChannel?: { whatsapp: number; email: number } }> {
  // The owner's test customers a send would also queue (ADR-079): never in `audience`, which is guests.
  const { real: kept, tests } = await eligibleWithTests(db, merchantId, rules, now, options);
  const held = drawHoldout(options.seed, kept, options.holdoutPercent, options.heldOutIds);
  const counted = { audience: kept.length - held.size, heldOut: held.size, tests: tests.length };
  if (options.channel !== "both") return counted;
  const [wa, email] = await Promise.all(
    (["whatsapp", "email"] as const).map(async (channel) => new Set((await eligibleWithTests(db, merchantId, rules, now, { ...options, channel })).real)),
  );
  const getting = kept.filter((id) => !held.has(id));
  return { ...counted, byChannel: { whatsapp: getting.filter((id) => wa.has(id)).length, email: getting.filter((id) => email.has(id)).length } };
}

/**
 * Customers of `rules` the promo leaves out for want of the guest's own yes, before any other filter.
 * The promo screen names them, so "Semua · 0" is not a dead end for a new merchant whose guests were
 * never asked (#544 point 10). WhatsApp: a number without WhatsApp promo consent. Email: a confirmed
 * address without email promo consent; an address never confirmed is `withUnconfirmedEmail`'s, said
 * apart (PM CRM on #673).
 */
export async function withoutPromoConsent(db: CrmConn, merchantId: string, rules: SegmentRules, now: Date, channel: "whatsapp" | "email" = "whatsapp"): Promise<number> {
  const consented = (eb: ExpressionBuilder<DB & { c: DB["crm_customers"] }, "c">) =>
    eb.exists(
      eb
        .selectFrom("crm_current_consents as cc")
        .select(sql`1`.as("one"))
        .whereRef("cc.customer_id", "=", "c.id")
        .where("cc.channel", "=", channel)
        .where("cc.purpose", "=", "marketing")
        .where("cc.granted", "=", true),
    );
  const hasAddress = (eb: ExpressionBuilder<DB & { c: DB["crm_customers"] }, "c">, confirmed: boolean) =>
    eb.exists(
      eb
        .selectFrom("crm_identities as i")
        .select(sql`1`.as("one"))
        .where("i.merchant_id", "=", merchantId)
        .whereRef("i.customer_id", "=", "c.id")
        .where("i.kind", "=", channel === "email" ? "email" : "phone")
        .$if(confirmed, (q) => q.where("i.verified_at", "is not", null)),
    );
  const row = await db
    .selectFrom("crm_customers as c")
    .select((eb) => eb.fn.countAll<string>().as("n"))
    .where(segmentCondition(rules, merchantId, now))
    .where((eb) => eb.and([hasAddress(eb, channel === "email"), eb.not(consented(eb))]))
    .executeTakeFirstOrThrow();
  return Number(row.n);
}

/**
 * Guests of `rules` with an email address but none confirmed: an email promo leaves them out
 * (`email_unconfirmed`, ADR-082), and the promo screen and the promo's result say so in the same words
 * (PM CRM on #673). Nobody is emailed to confirm: the guest confirms in Poin saya. `segmentCondition`
 * reads guests only, so the owner's test customers, held to the test list instead (ADR-079), are never
 * counted here or in `withoutPromoConsent` (Hermes on #675; a guard test holds it).
 */
export async function withUnconfirmedEmail(db: CrmConn, merchantId: string, rules: SegmentRules, now: Date): Promise<number> {
  const email = (eb: ExpressionBuilder<DB & { c: DB["crm_customers"] }, "c">, confirmed: boolean) =>
    eb.exists(
      eb
        .selectFrom("crm_identities as i")
        .select(sql`1`.as("one"))
        .where("i.merchant_id", "=", merchantId)
        .whereRef("i.customer_id", "=", "c.id")
        .where("i.kind", "=", "email")
        .$if(confirmed, (q) => q.where("i.verified_at", "is not", null)),
    );
  const row = await db
    .selectFrom("crm_customers as c")
    .select((eb) => eb.fn.countAll<string>().as("n"))
    .where(segmentCondition(rules, merchantId, now))
    .where((eb) => eb.and([email(eb, false), eb.not(email(eb, true))]))
    .executeTakeFirstOrThrow();
  return Number(row.n);
}
