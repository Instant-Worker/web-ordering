"use server";

import { revalidatePath } from "next/cache";
import { hasPermission } from "@/server/auth/policy";
import { requireMerchant } from "@/server/auth/session";
import { loadMenuIndex, loadStoreNames } from "@/server/crm-bridge";
import { crmDb } from "@/server/crm/db";
import { CrmError } from "@/server/crm/errors";
import { createQuickPromo, promoSendTime, sendAgain } from "@/server/crm/quick-promo";
import { ensureStyleTemplate, promoStyleKey, readyStyleKeys } from "@/server/crm/styles";
import { SUGGESTION_ATTRIBUTION_DAYS, promoAudience, sendAgainAudience } from "@/server/crm/suggestions";
import { getCampaign, promoCapDays, senderModes, whatsAppProvider } from "@/server/crm/messaging";
import { senderOffMessage } from "./_lib/campaign-status";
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
export async function sendQuickPromo(slug: string, form: QuickPromoForm): Promise<ReadyResult<{ campaignId: string; audience: number }>> {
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
  let result: { campaignId: string; audience: number };
  try {
    const mode = senderModes().whatsapp;
    if (mode === "off") throw new CrmError("WhatsApp belum tersambung. Hubungi tim Servana untuk menyambungkannya.");
    const input = parseQuickPromoForm(form, hasPermission(access, "crm.write"), now);
    const key = promoStyleKey(input.group.key, input.style);
    const ready = await readyStyleKeys(crm, merchantId, mode === "live" && whatsAppProvider() === "qontak");
    if (!ready.has(key)) throw new CrmError("Gaya pesan ini belum disetujui WhatsApp. Pilih gaya lain.");
    const [template, menu, stores] = await Promise.all([ensureStyleTemplate(crm, merchantId, key), loadMenuIndex(db, merchantId), loadStoreNames(db, merchantId)]);
    const rules = input.group.rules(now);
    const dishIds = new Set(menu.dishes.map((d) => d.id));
    const created = await createQuickPromo(
      crm,
      merchantId,
      {
        creationKey: input.creationKey,
        name: input.group.label,
        rules,
        templateId: template.id,
        reward: input.reward,
        rewardValidDays: input.validDays,
        holdoutPercent: input.holdoutPercent,
        holdoutSeed: input.holdoutSeed,
        attributionDays: SUGGESTION_ATTRIBUTION_DAYS,
        sendAt: input.sendAt,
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
    const counted = await promoAudience(crm, merchantId, rules, promoSendTime(input.sendAt, now), {
      purpose: "marketing",
      capDays: await promoCapDays(crm, merchantId),
      holdoutPercent: input.holdoutPercent,
      seed: input.holdoutSeed,
    });
    result = { campaignId: created.campaignId, audience: counted.audience };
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

/**
 * "Kirim lagi" on a sent promo (#400 unit 5, spec §10 F): the same group, message, reward and control
 * group, without the customers it brought back or who still hold its voucher. Two taps: this button,
 * then the toast's time to undo.
 */
export async function sendPromoAgain(slug: string, campaignId: string, creationKey: string): Promise<ReadyResult<{ campaignId: string; audience: number }>> {
  const context = await requireMerchant(slug);
  const { access } = context;
  const merchantId = access.merchantId;
  if (!hasPermission(access, "crm.campaign") || (await crmStoreScope(merchantId, access.membershipId))) {
    trackStaffActionDenied("campaign_scheduled", context);
    return { ok: false, error: DENIED };
  }
  if (!/^[0-9a-f-]{36}$/i.test(String(campaignId ?? ""))) return { ok: false, error: "Promo tidak ditemukan." };
  let created: string;
  let audience: number;
  try {
    const crm = crmDb(getDb());
    // The source promo's own channel, as the old form's actions ask: an email promo is not WhatsApp's.
    const source = await getCampaign(crm, merchantId, campaignId);
    const off = source && senderOffMessage(source.channel, senderModes());
    if (off) throw new CrmError(off);
    created = (await sendAgain(crm, merchantId, campaignId, String(creationKey ?? ""), access.membershipId)).campaignId;
    audience = (await sendAgainAudience(crm, merchantId, created, new Date())) ?? 0;
  } catch (error) {
    if (error instanceof CrmError) {
      trackStaffActionRejected("campaign_scheduled", context, "rule");
      return { ok: false, error: error.message };
    }
    throw error;
  }
  trackStaffAction("crm", "campaign_scheduled", context);
  revalidatePath(`/admin/m/${slug}/crm`, "layout");
  return { ok: true, campaignId: created, audience };
}
