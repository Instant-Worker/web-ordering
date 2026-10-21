import { createHash } from "node:crypto";
import { sql } from "kysely";
import { formatIdr } from "@/lib/ordering/cart";
import { NO_AUDIENCE, NO_AUDIENCE_AGAIN, PROMO_MAX_VALID_DAYS, PROMO_NO_VOUCHER_DAYS } from "@/lib/crm/promo-copy";
import { promoNoneBeforeEnd } from "@/lib/crm/promo-spread";
import { promoAudience, sendAgainOptions } from "./audience";
import { inTransaction, toInt, type CrmConn, type CrmTx } from "./db";
import { CrmError } from "./errors";
import { getTemplate, promoCapDays, validateCampaign } from "./messaging";
import { checkSegmentIds, parseSegmentRules, saveSegment, type KnownSegmentIds, type SegmentRules } from "./segments";
import { saveVoucherProgram } from "./vouchers";
import { liveWhatsAppGuard, promoBacklog, promoCapacity, type WhatsAppGuard } from "./wa-sender-state";

/**
 * The one-screen promo of #400 (ADR-069): who, which reward, which message style, and send. Staff
 * no longer build a segment, a template and a campaign one by one; this makes the group, a one-off
 * voucher programme and the campaign in one transaction, keyed by the form's `creationKey` so a
 * double tap makes one promo. Group and voucher are hidden from the saved lists.
 */

/** "Kirim" schedules this far ahead; the undo toast lasts until the dispatcher claims a message. */
export const SEND_GRACE_MS = 10_000;

export type PromoReward =
  | { kind: "none" }
  | { kind: "amount"; amount: number; minSpend: number }
  | { kind: "percent"; percent: number; maxDiscount: number | null; minSpend: number }
  | { kind: "free_dish"; dishId: string; minSpend: number };

export interface QuickPromoInput {
  /** Made when the form opens; the same key twice returns the first promo. */
  creationKey: string;
  /** Shown in results, such as "Lama tidak datang · Rp10.000". */
  name: string;
  /**
   * The group's rules, from one of the screen's group chips. Ignored with `sourceCampaignId`: a send
   * again goes to the source promo's own group (#593 review 5600304483).
   */
  rules: SegmentRules;
  /** An approved promo message (a message style's template). */
  templateId: string;
  reward: PromoReward;
  rewardValidDays: number;
  holdoutPercent: number;
  /**
   * Fixes who lands in the holdout. A suggestion passes its own seed so the
   * people it promised to hold back are the same people the send holds back.
   */
  holdoutSeed?: string;
  attributionDays: number;
  /** When to send; null is now (after SEND_GRACE_MS). */
  sendAt: Date | null;
  /**
   * "Kirim lagi" from the promo screen: the sent promo this one sends again. The send then leaves
   * out who that chain brought back or who still holds its voucher, and keeps its comparison group.
   */
  sourceCampaignId?: string | null;
}

export interface QuickPromoKnown {
  segment: KnownSegmentIds;
  dishIds: ReadonlySet<string>;
  /** Names of the menu's dishes, so a free item's voucher is called "Gratis Kopi Susu". */
  dishNames?: ReadonlyMap<string, string>;
}

/**
 * What the one-off voucher is called where the guest sees it ("Poin saya", the cashier) and in
 * {{hadiah}}: the reward itself, not the promo's internal name.
 */
export function rewardName(reward: PromoReward, dishName: string | null): string {
  if (reward.kind === "amount") return `Potongan ${formatIdr(reward.amount)}`;
  if (reward.kind === "percent") return `Diskon ${reward.percent}%`;
  if (reward.kind === "free_dish") return `Gratis ${dishName?.trim() || "1 item"}`;
  return "Tanpa hadiah";
}

const CREATION_KEY = /^[A-Za-z0-9_-]{8,80}$/;

export function validateQuickPromo(input: QuickPromoInput): void {
  if (!CREATION_KEY.test(input.creationKey)) throw new CrmError("Muat ulang halaman, lalu kirim lagi.");
  // The campaign's own rules on name, control group and measuring window; the group is made here.
  validateCampaign({ ...input, segmentId: "made-with-the-promo", voucherProgramId: null });
  const reward = input.reward;
  const whole = (n: number, min: number) => Number.isInteger(n) && n >= min;
  if (reward.kind !== "none" && !whole(reward.minSpend, 0)) throw new CrmError("Minimal belanja tidak valid.");
  if (reward.kind === "amount" && !whole(reward.amount, 1_000)) throw new CrmError("Potongan minimal Rp1.000.");
  if (reward.kind === "percent" && !(whole(reward.percent, 1) && reward.percent <= 100)) throw new CrmError("Diskon persen antara 1 dan 100.");
  if (reward.kind === "free_dish" && !reward.dishId) throw new CrmError("Pilih item menu yang digratiskan.");
  if (!whole(input.rewardValidDays, 1) || input.rewardValidDays > PROMO_MAX_VALID_DAYS) throw new CrmError(`Masa berlaku hadiah 1 sampai ${PROMO_MAX_VALID_DAYS} hari.`);
}

/** A name for a hidden row, unique per promo and within the 80 characters the tables allow. */
/** When a promo goes out: the picked time, or right after the grace period that lets "Batalkan" work. */
export function promoSendTime(picked: Date | null, now: Date): Date {
  return picked && picked.getTime() > now.getTime() + SEND_GRACE_MS ? picked : new Date(now.getTime() + SEND_GRACE_MS);
}

/**
 * The hidden group's name, unique per merchant (crm_segments' name index). It ends in a hash of the
 * whole creation key: the first 12 characters were not enough, since keys share prefixes such as
 * "saran-" or "lagi-", and a cancelled suggestion sent again collided (#511 CI). The same key still
 * gives the same name, so a repeated tap stays one promo.
 */
export function oneOffName(label: string, key: string): string {
  return `${label.trim().slice(0, 60)} · ${createHash("sha256").update(key).digest("hex").slice(0, 16)}`;
}

async function lockCreationKey(trx: CrmTx, merchantId: string, key: string) {
  await sql`SELECT pg_advisory_xact_lock(hashtextextended(${`crm:promo:${merchantId}:${key}`}, 0))`.execute(trx);
}

async function campaignByKey(trx: CrmTx, merchantId: string, key: string): Promise<string | null> {
  const row = await trx
    .selectFrom("crm_campaigns")
    .select("id")
    .where("merchant_id", "=", merchantId)
    .where("creation_key", "=", key)
    .executeTakeFirst();
  return row?.id ?? null;
}

async function marketingTemplate(trx: CrmTx, merchantId: string, templateId: string) {
  const template = await getTemplate(trx, merchantId, templateId);
  if (!template) throw new CrmError("Isi pesan tidak ditemukan. Muat ulang halaman.", "not_found");
  if (template.purpose !== "marketing") throw new CrmError("Kirim promo memakai isi pesan promo.");
  return template;
}

/**
 * The group of the promo sent again, from the source campaign itself, never from the chip the screen
 * had picked (#593 review 5600304483): a suggestion card's group matches no chip.
 */
async function sourceRules(trx: CrmTx, merchantId: string, sourceId: string): Promise<SegmentRules> {
  const source = await trx
    .selectFrom("crm_campaigns as k")
    .leftJoin("crm_segments as s", (join) => join.onRef("s.id", "=", "k.segment_id").onRef("s.merchant_id", "=", "k.merchant_id"))
    .leftJoin("crm_message_templates as t", (join) => join.onRef("t.id", "=", "k.template_id").onRef("t.merchant_id", "=", "k.merchant_id"))
    .select(["k.status", "s.rules", "t.channel"])
    .where("k.merchant_id", "=", merchantId)
    .where("k.id", "=", sourceId)
    .executeTakeFirst();
  if (!source) throw new CrmError("Promo tidak ditemukan.", "not_found");
  if (source.status !== "sent") throw new CrmError("Promo ini belum selesai terkirim, jadi belum bisa dikirim lagi.");
  // Kirim promo sends by WhatsApp: an email promo is not sent again by another channel (#593 audit).
  if (source.channel !== "whatsapp") throw new CrmError("Promo ini dikirim lewat email, jadi tidak dikirim lagi lewat WhatsApp.");
  if (source.rules == null) throw new CrmError("Kelompok promo ini sudah tidak ada, jadi belum bisa dikirim lagi.", "not_found");
  return parseSegmentRules(source.rules);
}

/**
 * Creates and schedules one promo. Returns the campaign and whether this call made it (false for a
 * repeated tap with the same key).
 */
export async function createQuickPromo(
  db: CrmConn,
  merchantId: string,
  input: QuickPromoInput,
  known: QuickPromoKnown,
  createdBy: string | null,
  now = new Date(),
  /** The live WhatsApp guard, whose daily promo limit decides who is reached before the promo ends. */
  whatsApp: WhatsAppGuard | null = liveWhatsAppGuard(),
): Promise<{ campaignId: string; created: boolean }> {
  validateQuickPromo(input);
  const sourceId = input.sourceCampaignId ?? null;
  // A send again's group is the source's, already checked when it was saved.
  if (!sourceId) checkSegmentIds(input.rules, known.segment);
  if (input.reward.kind === "free_dish" && !known.dishIds.has(input.reward.dishId)) {
    throw new CrmError("Item menu tidak ditemukan. Muat ulang halaman.");
  }
  return inTransaction(db, async (trx) => {
    await lockCreationKey(trx, merchantId, input.creationKey);
    const existing = await campaignByKey(trx, merchantId, input.creationKey);
    if (existing) return { campaignId: existing, created: false };
    await marketingTemplate(trx, merchantId, input.templateId);

    const name = input.name.trim();
    const rules = sourceId ? await sourceRules(trx, merchantId, sourceId) : input.rules;
    const segmentId = await saveSegment(
      trx,
      merchantId,
      null,
      { name: oneOffName(name, input.creationKey), description: null, rules, oneOff: true },
      now,
      sourceId ? undefined : known.segment,
    );
    const voucherProgramId = await oneOffVoucherProgram(trx, merchantId, input.reward, input.rewardValidDays, known);
    const sendAt = promoSendTime(input.sendAt, now);
    const row = await trx
      .insertInto("crm_campaigns")
      .values({
        merchant_id: merchantId,
        name,
        segment_id: segmentId,
        template_id: input.templateId,
        voucher_program_id: voucherProgramId,
        holdout_percent: input.holdoutPercent,
        holdout_seed: input.holdoutSeed ?? null,
        attribution_days: input.attributionDays,
        source_campaign_id: sourceId,
        status: "scheduled",
        scheduled_at: sendAt,
        creation_key: input.creationKey,
        created_by: createdBy,
        created_at: now,
      })
      .returning("id")
      .executeTakeFirstOrThrow();
    // Counted as the send counts (`promoAudience`), at the time it will go out: a promo booked past
    // the weekly cap reaches people who are capped today (review 5588323952). The throw rolls back
    // the group, the voucher programme and the promo.
    const counted = await promoAudience(trx, merchantId, rules, sendAt, {
      purpose: "marketing",
      capDays: await promoCapDays(trx, merchantId),
      holdoutPercent: input.holdoutPercent,
      seed: input.holdoutSeed ?? row.id,
      ...(sourceId ? await sendAgainOptions(trx, merchantId, sourceId, sendAt) : {}),
    });
    if (counted.audience === 0) throw new CrmError(sourceId ? NO_AUDIENCE_AGAIN : NO_AUDIENCE);
    // A send now that nobody gets before it ends is refused in the screen's own words (QA on #604):
    // the screen's check alone was skipped by an old tab or a hand-made request. A scheduled send is
    // counted at its time, as the screen does not block it either.
    if (whatsApp && sendAt.getTime() <= now.getTime() + SEND_GRACE_MS) {
      const days = voucherProgramId ? input.rewardValidDays : PROMO_NO_VOUCHER_DAYS;
      const refused = promoNoneBeforeEnd({
        recipients: counted.audience,
        backlog: await promoBacklog(trx),
        capacity: await promoCapacity(trx, whatsApp.config, whatsApp.senderKey, now, PROMO_MAX_VALID_DAYS + 1),
        promoEndsAt: new Date(now.getTime() + days * 86_400_000),
        voucher: Boolean(voucherProgramId),
      });
      if (refused) throw new CrmError(refused);
    }
    return { campaignId: row.id, created: true };
  });
}

export interface PromoSendState {
  status: "draft" | "scheduled" | "sending" | "sent" | "cancelled";
  /** True while "Batalkan" still withdraws the whole promo: nothing has been claimed yet. */
  undoable: boolean;
  /**
   * Messages queued or sent so far: the people it goes to. Smaller than the group the owner picked,
   * because the control group and the suppressed (no consent, no contact, a promo within the cap)
   * are not counted; the result card explains the difference, this number does not shrink later.
   */
  recipients: number;
  claimed: number;
}

/**
 * Where a promo stands, for the toast after "Kirim": undoable until the dispatcher claims its first
 * message, or while it waits for its time (ADR-069).
 */
export async function promoSendState(db: CrmConn, merchantId: string, campaignId: string): Promise<PromoSendState | null> {
  const campaign = await db
    .selectFrom("crm_campaigns")
    .select("status")
    .where("merchant_id", "=", merchantId)
    .where("id", "=", campaignId)
    .executeTakeFirst();
  if (!campaign) return null;
  const counts = await db
    .selectFrom("crm_messages")
    .select([
      sql<string>`count(*) filter (where status in ('queued','sent','delivered','read'))`.as("recipients"),
      sql<string>`count(*) filter (where claimed_at is not null)`.as("claimed"),
      sql<string>`count(*) filter (where status = 'queued' and claimed_at is null)`.as("unclaimed"),
    ])
    .where("merchant_id", "=", merchantId)
    .where("campaign_id", "=", campaignId)
    .executeTakeFirstOrThrow();
  const status = campaign.status as PromoSendState["status"];
  const claimed = toInt(counts.claimed);
  const waiting = status === "draft" || status === "scheduled" || status === "sending" || toInt(counts.unclaimed) > 0;
  return { status, undoable: status !== "cancelled" && claimed === 0 && waiting, recipients: toInt(counts.recipients), claimed };
}

/**
 * The voucher programme a promo or a single gift makes on the spot (ADR-069): named after its reward,
 * hidden from the saved list, one use per voucher. Null for "Tanpa".
 */
export async function oneOffVoucherProgram(
  trx: CrmConn,
  merchantId: string,
  reward: PromoReward,
  validDays: number,
  known: { dishIds: ReadonlySet<string>; dishNames?: ReadonlyMap<string, string> },
): Promise<string | null> {
  if (reward.kind === "none") return null;
  return saveVoucherProgram(
    trx,
    merchantId,
    null,
    {
      name: rewardName(reward, reward.kind === "free_dish" ? (known.dishNames?.get(reward.dishId) ?? null) : null).slice(0, 80),
      discountType: reward.kind === "free_dish" ? "free_dish" : reward.kind,
      value: reward.kind === "amount" ? reward.amount : reward.kind === "percent" ? reward.percent : 0,
      maxDiscount: reward.kind === "percent" ? reward.maxDiscount : null,
      minSpend: reward.minSpend,
      freeDishId: reward.kind === "free_dish" ? reward.dishId : null,
      storeIds: null,
      channels: null,
      sharedCode: null,
      validDays,
      startsAt: null,
      endsAt: null,
      usageLimit: null,
      perCustomerLimit: 1,
      pointsCost: null,
      minTierRank: 0,
      isActive: true,
    },
    { storeIds: new Set(), dishIds: known.dishIds },
    true,
  );
}
