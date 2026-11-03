"use server";

import { revalidatePath } from "next/cache";
import { hasPermission } from "@/server/auth/policy";
import { requireMerchant } from "@/server/auth/session";
import { loadMenuIndex, loadStoreNames } from "@/server/crm-bridge";
import { crmDb } from "@/server/crm/db";
import { CrmError } from "@/server/crm/errors";
import { createQuickPromo, promoChannelOff, promoSendTime } from "@/server/crm/quick-promo";
import { ensureStyleTemplate, promoStyleKey, readyStyleKeys } from "@/server/crm/styles";
import { SUGGESTION_ATTRIBUTION_DAYS, promoAudience } from "@/server/crm/suggestions";
import { sendAgainOptions } from "@/server/crm/audience";
import { sendAgainName, sendAgainSource } from "@/server/crm/send-again-source";
import { SEND_AGAIN_REFUSED } from "@/lib/crm/promo-copy";
import { promoCapDays } from "@/server/crm/messaging";
import { getDb } from "@/server/db/client";
import { CrmAssistantError, getCrmAssistant } from "@/server/ai/crm-assistant";
import { INTENT_MAX_LENGTH, checkPromoIntent, matchPromoIntent, type PromoIntent } from "@/server/crm/promo-intent";
import { consumeRate } from "@/server/limits";
import { aiAssistEnabled, trackAiUse, trackStaffAction, trackStaffActionDenied, trackStaffActionRejected } from "@/server/telemetry/staff";
import { crmStoreScope } from "./_lib/access";
import type { ReadyResult } from "./suggestion-actions";
import { parseQuickPromoForm, type QuickPromoForm } from "@/server/crm/promo-form";

const DENIED = "Akun Anda tidak punya izin untuk perubahan ini.";

/** "Kirim sekarang ke N orang" on the one-screen promo (#400 unit 5). */
export async function sendQuickPromo(slug: string, form: QuickPromoForm): Promise<ReadyResult<{ campaignId: string; audience: number; tests: number }>> {
  const context = await requireMerchant(slug);
  const { access } = context;
  const merchantId = access.merchantId;
  if (!hasPermission(access, "crm.campaign") || (await crmStoreScope(merchantId, access.membershipId))) {
    trackStaffActionDenied("campaign_scheduled", context);
    return { ok: false, error: DENIED };
  }
  const db = getDb();
  const crm = crmDb(db);
  const now = new Date();
  let result: { campaignId: string; audience: number; tests: number };
  try {
    const input = parseQuickPromoForm(form, hasPermission(access, "crm.write"), now);
    // "Kirim lagi" (#593 review 5600304483): the source promo's own group, name, message kind and
    // channel, read from the campaign, whatever the form's chips say.
    const source = input.sourceCampaignId ? await sendAgainSource(crm, merchantId, input.sourceCampaignId, now) : null;
    if (input.sourceCampaignId && !source) throw new CrmError(SEND_AGAIN_REFUSED);
    const channel = source ? source.channel : input.channel;
    const off = promoChannelOff(channel);
    if (off) throw new CrmError(off);
    const kind = source ? source.kind : input.group.key;
    const key = promoStyleKey(kind, input.style);
    const ready = await readyStyleKeys(crm, merchantId);
    // Every style is ready on both channels today, so this guards an unknown key only, and names no channel (Hermes on #673).
    if (!ready.has(key)) throw new CrmError("Gaya pesan ini tidak tersedia. Pilih gaya lain.");
    // "WhatsApp dan email": the style's two texts, sent as one promo (#540, ADR-088).
    const [template, emailTemplate, menu, stores] = await Promise.all([
      ensureStyleTemplate(crm, merchantId, key, channel === "email" ? "email" : "whatsapp"),
      channel === "both" ? ensureStyleTemplate(crm, merchantId, key, "email") : null,
      loadMenuIndex(db, merchantId),
      loadStoreNames(db, merchantId),
    ]);
    const rules = source ? source.rules : input.group.rules(now);
    const dishIds = new Set(menu.dishes.map((d) => d.id));
    const created = await createQuickPromo(
      crm,
      merchantId,
      {
        creationKey: input.creationKey,
        name: source ? sendAgainName(source.name) : input.group.label,
        rules,
        templateId: template.id,
        emailTemplateId: emailTemplate?.id ?? null,
        reward: input.reward,
        rewardValidDays: input.validDays,
        holdoutPercent: input.holdoutPercent,
        holdoutSeed: input.holdoutSeed,
        attributionDays: SUGGESTION_ATTRIBUTION_DAYS,
        sendAt: input.sendAt,
        sourceCampaignId: input.sourceCampaignId,
      },
      {
        segment: { tierIds: new Set(), dishIds, storeIds: new Set(stores.keys()) },
        dishIds,
        dishNames: new Map(menu.dishes.map((d) => [d.id, d.name])),
      },
      access.membershipId,
      now,
    );
    // The toast's count, at the time the promo goes out, as createQuickPromo counted it.
    const sendTime = promoSendTime(input.sendAt, now);
    const counted = await promoAudience(crm, merchantId, rules, sendTime, {
      purpose: "marketing",
      // The send's own channel, so the toast cannot count another (Hermes on #609).
      channel,
      capDays: await promoCapDays(crm, merchantId),
      holdoutPercent: input.holdoutPercent,
      seed: input.holdoutSeed,
      ...(input.sourceCampaignId ? await sendAgainOptions(crm, merchantId, input.sourceCampaignId, sendTime) : {}),
    });
    result = { campaignId: created.campaignId, audience: counted.audience, tests: counted.tests };
  } catch (error) {
    if (error instanceof CrmError) {
      trackStaffActionRejected("campaign_scheduled", context, "rule");
      return { ok: false, error: error.message };
    }
    throw error;
  }
  trackStaffAction("crm", "campaign_scheduled", context);
  revalidatePath(`/admin/m/${slug}/crm`, "layout");
  return { ok: true, ...result };
}

/**
 * "Mau kirim apa?" (#400 unit 7): the owner's sentence read into the screen's choices. With an AI
 * key the model fills them ("dipilih AI"); without one, or when the model fails, keyword rules do
 * ("dipilih otomatis", PM decision 2). Both pass `checkPromoIntent`, so only the screen's own
 * choices and this merchant's dishes come back.
 */
export async function readPromoSentence(slug: string, sentence: string): Promise<ReadyResult<{ intent: PromoIntent; by: "ai" | "keywords" }>> {
  const context = await requireMerchant(slug);
  const merchantId = context.access.merchantId;
  if (!hasPermission(context.access, "crm.campaign")) return { ok: false, error: DENIED };
  const text = String(sentence ?? "").trim();
  if (!text) return { ok: false, error: "Tulis dulu promo yang ingin dikirim." };
  if (text.length > INTENT_MAX_LENGTH) return { ok: false, error: `Maksimal ${INTENT_MAX_LENGTH} karakter.` };
  const db = getDb();
  const menu = await loadMenuIndex(db, merchantId);
  const dishes = menu.dishes.map((d) => ({ id: d.id, name: d.name }));
  const keywords = () => ({ ok: true as const, intent: matchPromoIntent(text, dishes), by: "keywords" as const });
  const assistant = getCrmAssistant();
  if (!assistant?.isModel || !(await aiAssistEnabled(context))) return keywords();
  if (!(await consumeRate(db, "ai_merchant", merchantId))) return keywords();
  try {
    const picked = checkPromoIntent(await assistant.pickPromo({ sentence: text, dishes }), dishes);
    // The model can only pick menu ids, so a free item that is not on the menu is named by the rules (#551).
    const intent = picked.reward ? picked : { ...picked, missingDish: picked.missingDish ?? matchPromoIntent(text, dishes).missingDish };
    trackAiUse(context, "pick_promo", { ok: true });
    return { ok: true, intent, by: "ai" };
  } catch (error) {
    if (!(error instanceof CrmAssistantError)) throw error;
    trackAiUse(context, "pick_promo", { ok: false, reason: "provider" });
    return keywords();
  }
}
