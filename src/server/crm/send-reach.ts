import { NO_AUDIENCE, NO_AUDIENCE_AGAIN, EMAIL_PROMO_PAUSED, PROMO_MAX_VALID_DAYS, PROMO_NO_VOUCHER_DAYS } from "@/lib/crm/promo-copy";
import { promoNoneBeforeEnd } from "@/lib/crm/promo-spread";
import { promoAudience, sendAgainOptions } from "./audience";
import { inTransaction, type CrmConn } from "./db";
import { emailPromoPaused } from "./email-pause";
import type { SendChannel } from "./holdout";
import { CrmError } from "./errors";
import { getTemplate, markCampaignScheduled, promoCapDays } from "./messaging";
import { getSegment, type SegmentRules } from "./segments";
import { getVoucherProgram } from "./vouchers";
import { liveWhatsAppGuard, promoBacklog, promoCapacity, type WhatsAppGuard } from "./wa-sender-state";

/*
 * Whether a promo send reaches anyone: one rule for every way staff start a promo (#601, QA on #604).
 * The one-screen promo, "Kirim lagi" and the suggestion sheet (`createQuickPromo`), and the campaign
 * form and "Jadwalkan" on a draft (`scheduleCampaign` below), all ask `reachRefusal` on the server and
 * refuse in the screen's own words. What it decides:
 *
 * - **Nobody in the group can get it** (counted on the send's channel, at the send's time): refused,
 *   for a send now and a scheduled one alike; a schedule is counted at its own time, when a weekly
 *   cap may have passed.
 * - **Nobody gets it before it ends**: refused for a WhatsApp promo sent now while WhatsApp is live,
 *   when the number's promo quota, behind the queue, has no slot before the voucher (or the no-voucher
 *   limit) ends. Not for email, which has no daily quota, nor for a schedule, whose quota and queue
 *   are not known yet.
 *
 * A scheduled promo that turns due (`runDueCampaigns`, from the CRM tick) is not refused then: nobody
 * is there to read a refusal. It queues whom it reaches; what cannot go before its end expires
 * ("Kedaluwarsa, tidak dikirim") and the result card says so. Automations are not promo sends and are
 * outside this rule.
 */

/** A send within this much of now is "now" (`promoSendTime`). */
export const SEND_GRACE_MS = 10_000;

export const isSendNow = (sendAt: Date, now: Date) => sendAt.getTime() <= now.getTime() + SEND_GRACE_MS;

export interface ReachInput {
  rules: SegmentRules;
  channel: SendChannel;
  purpose: "marketing" | "transactional";
  holdoutPercent: number;
  seed: string;
  /** A "Kirim lagi": its source, whose skips and comparison group it keeps. */
  sourceCampaignId: string | null;
  /** How long the voucher lives, in days; null without a voucher. */
  voucherDays: number | null;
  sendAt: Date;
  now: Date;
  whatsApp: WhatsAppGuard | null;
}

/** Why this send reaches nobody, in the promo screen's words, or null when it reaches someone. */
export async function reachRefusal(db: CrmConn, merchantId: string, input: ReachInput): Promise<string | null> {
  // A paused merchant's email promos reach nobody until the day's refusals clear (#674, ADR-083), and
  // that is the reason to say, before counting the group.
  if (input.channel === "email" && input.purpose === "marketing" && (await emailPromoPaused(db, merchantId, input.now))) return EMAIL_PROMO_PAUSED;
  const counted = await promoAudience(db, merchantId, input.rules, input.sendAt, {
    purpose: input.purpose,
    channel: input.channel,
    capDays: await promoCapDays(db, merchantId),
    holdoutPercent: input.holdoutPercent,
    seed: input.seed,
    ...(input.sourceCampaignId ? await sendAgainOptions(db, merchantId, input.sourceCampaignId, input.sendAt) : {}),
  });
  // A send that reaches only the owner's test customers is QA's own test (ADR-079), not a send to nobody.
  const recipients = counted.audience + counted.tests;
  if (recipients === 0) return input.sourceCampaignId ? NO_AUDIENCE_AGAIN : NO_AUDIENCE;
  if (!input.whatsApp || input.channel === "email" || input.purpose !== "marketing" || !isSendNow(input.sendAt, input.now)) return null;
  return promoNoneBeforeEnd({
    // Test copies take the number's daily slots like any promo. With "WhatsApp dan email" only the guests
    // WhatsApp reaches take them: email has no daily limit (ADR-082, ADR-093), as the promo screen counts it.
    recipients: (input.channel === "both" ? (counted.byChannel?.whatsapp ?? 0) : counted.audience) + counted.tests,
    backlog: await promoBacklog(db),
    capacity: await promoCapacity(db, input.whatsApp.config, input.whatsApp.senderKey, input.now, PROMO_MAX_VALID_DAYS + 1),
    promoEndsAt: new Date(input.now.getTime() + (input.voucherDays ?? PROMO_NO_VOUCHER_DAYS) * 86_400_000),
    voucher: input.voucherDays !== null,
  });
}

/**
 * Schedules a draft campaign (the campaign form's "Kirim sekarang" and "Jadwalkan", and "Jadwalkan" on a
 * draft). `at` in the past or omitted means "send on the next tick". Refused, with nothing changed,
 * when `reachRefusal` says the send reaches nobody.
 */
export async function scheduleCampaign(db: CrmConn, merchantId: string, campaignId: string, at: Date, now = new Date(), whatsApp: WhatsAppGuard | null = liveWhatsAppGuard()) {
  await inTransaction(db, async (trx) => {
    const campaign = await trx
      .selectFrom("crm_campaigns")
      .select(["segment_id", "template_id", "email_template_id", "voucher_program_id", "holdout_percent", "holdout_seed", "source_campaign_id"])
      .where("merchant_id", "=", merchantId)
      .where("id", "=", campaignId)
      .where("status", "=", "draft")
      .forUpdate()
      .executeTakeFirst();
    if (!campaign) throw new CrmError("Hanya promo draf yang bisa dijadwalkan.");
    const [segment, template, program] = await Promise.all([
      getSegment(trx, merchantId, campaign.segment_id),
      getTemplate(trx, merchantId, campaign.template_id),
      campaign.voucher_program_id ? getVoucherProgram(trx, merchantId, campaign.voucher_program_id) : Promise.resolve(null),
    ]);
    if (!segment) throw new CrmError("Kelompok pelanggan tidak ditemukan.", "not_found");
    if (!template) throw new CrmError("Isi pesan tidak ditemukan.", "not_found");
    const sendAt = at < now ? now : at;
    const refused = await reachRefusal(trx, merchantId, {
      rules: segment.rules,
      // "WhatsApp dan email" (#737, ADR-093): counted as the promo screen counts it, people once.
      channel: campaign.email_template_id ? "both" : template.channel,
      purpose: template.purpose === "marketing" ? "marketing" : "transactional",
      holdoutPercent: campaign.holdout_percent,
      seed: campaign.holdout_seed ?? campaignId,
      sourceCampaignId: campaign.source_campaign_id,
      voucherDays: program ? program.validDays : null,
      sendAt,
      now,
      whatsApp,
    });
    if (refused) throw new CrmError(refused);
    await markCampaignScheduled(trx, merchantId, campaignId, at, now);
  });
}
