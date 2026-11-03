import type { CrmConn } from "./db";
import { promoGroupForRules } from "./promo-groups";
import { parseSegmentRules, type SegmentRules } from "./segments";
import { STYLE_LABELS, type PromoKind, type PromoStyle } from "./styles";
import { SUGGESTION_PROMO_KIND, SUGGESTION_RULES } from "./suggestions";

const PROMO_STYLE_KEY = /^promo\.(lapsed|loyal|birthday|everyone)\.([a-z]+)$/;

/**
 * The sent promo "Kirim lagi" sends again (#593 review 5600304483): its own group, read from the
 * campaign, never from a chip. Any promo can be sent again: a chip promo, a suggestion card's
 * promo (lapsed_loyal, birthday_week) or one to a saved group.
 */
export interface SendAgainSource {
  campaignId: string;
  /** The promo's own name, shown as the fixed group on the screen. */
  name: string;
  /** The group's rules as the promo stored them. */
  rules: SegmentRules;
  /** Which promo kind's message styles the screen offers. */
  kind: PromoKind;
  /** The style the promo was sent in, when its message was one of the styles. */
  style: PromoStyle | null;
  /** The channel it went by ("both": WhatsApp dan email, #540); a send again goes the same way, to the same comparison group (ADR-082). */
  channel: "whatsapp" | "email" | "both";
}

/** Rules compared as values: keys in any order, undefined left out. */
function canonical(rules: unknown): string {
  return JSON.stringify(rules, (_key, value) =>
    value && typeof value === "object" && !Array.isArray(value)
      ? Object.fromEntries(Object.entries(value as Record<string, unknown>).filter(([, v]) => v !== undefined).sort(([a], [b]) => a.localeCompare(b)))
      : value,
  );
}

/**
 * The promo kind of a group's rules, used only to pick message styles: a chip's kind, else the
 * suggestion card's kind (lapsed_loyal is "lapsed", birthday_week is "birthday"), else "everyone".
 */
export function promoKindForRules(rules: SegmentRules, now: Date): PromoKind {
  const chip = promoGroupForRules(rules, now);
  if (chip) return chip.key;
  const wanted = canonical(rules);
  for (const [kind, suggested] of Object.entries(SUGGESTION_RULES) as [keyof typeof SUGGESTION_RULES, SegmentRules][]) {
    const promoKind = SUGGESTION_PROMO_KIND[kind];
    if (promoKind && canonical(suggested) === wanted) return promoKind;
  }
  return "everyone";
}

/** The new promo's name: the source's, marked once, so a re-send of a re-send is not "· lagi · lagi". */
export function sendAgainName(sourceName: string): string {
  return `${sourceName.replace(/( · lagi)+$/, "").slice(0, 70)} · lagi`;
}

/** Why a promo cannot be sent again; the screen says which (#593 audit). */
export type SendAgainRefusal = "missing" | "not_sent" | "cancelled";

/**
 * The sent promo of this merchant, with its group's rules, or why it cannot be sent again: gone or
 * another merchant's, not finished sending (scheduled, sending), or cancelled. The screen says so
 * instead of opening on another group. A promo's
 * group cannot be deleted while a promo uses it (`deleteSegment`, and the foreign key).
 */
export async function lookUpSendAgain(
  db: CrmConn,
  merchantId: string,
  campaignId: string,
  now: Date,
): Promise<{ ok: true; source: SendAgainSource } | { ok: false; reason: SendAgainRefusal }> {
  const row = await db
    .selectFrom("crm_campaigns as k")
    .innerJoin("crm_segments as s", (join) => join.onRef("s.id", "=", "k.segment_id").onRef("s.merchant_id", "=", "k.merchant_id"))
    .innerJoin("crm_message_templates as t", (join) => join.onRef("t.id", "=", "k.template_id").onRef("t.merchant_id", "=", "k.merchant_id"))
    .select(["k.id", "k.name", "k.status", "k.email_template_id", "s.rules", "t.style_key", "t.channel"])
    .where("k.merchant_id", "=", merchantId)
    .where("k.id", "=", campaignId)
    .executeTakeFirst();
  if (!row) return { ok: false, reason: "missing" };
  // Cancelled is said apart: it will never finish sending (QA on #604).
  if (row.status === "cancelled") return { ok: false, reason: "cancelled" };
  if (row.status !== "sent") return { ok: false, reason: "not_sent" };
  const rules = parseSegmentRules(row.rules);
  const styled = row.style_key ? PROMO_STYLE_KEY.exec(row.style_key) : null;
  const style = styled && styled[2] in STYLE_LABELS ? (styled[2] as PromoStyle) : null;
  return {
    ok: true,
    source: {
      campaignId: row.id,
      name: row.name,
      rules,
      // The message style the promo went out in names its kind; the rules decide only without one.
      kind: styled ? (styled[1] as PromoKind) : promoKindForRules(rules, now),
      style,
      channel: row.email_template_id ? "both" : row.channel === "email" ? "email" : "whatsapp",
    },
  };
}

/** The source promo, or null when it cannot be sent again (`lookUpSendAgain` says why). */
export async function sendAgainSource(db: CrmConn, merchantId: string, campaignId: string, now: Date): Promise<SendAgainSource | null> {
  const found = await lookUpSendAgain(db, merchantId, campaignId, now);
  return found.ok ? found.source : null;
}
