"use server";

import { revalidatePath } from "next/cache";
import { hasPermission } from "@/server/auth/policy";
import { requireMerchant, type MerchantContext } from "@/server/auth/session";
import { getDb } from "@/server/db/client";
import { crmDb, type CrmDb } from "@/server/crm/db";
import { CrmError } from "@/server/crm/errors";
import { senderModes } from "@/server/crm/messaging";
import { promoChannelOff, promoSendState } from "@/server/crm/quick-promo";
import { STYLE_LABELS, ensureStyleTemplate, promoStyleKey, readyStyleKeys, type PromoStyle } from "@/server/crm/styles";
import { SUGGESTION_PROMO_KIND, cancelSuggestionSend, getSuggestion, sendSuggestion, suggestionBothReach, switchOnPointsReminder } from "@/server/crm/suggestions";
import { trackStaffAction, trackStaffActionDenied, trackStaffActionRejected } from "@/server/telemetry/staff";
import type { CrmAction } from "@/lib/telemetry/events";
import { crmStoreScope } from "./_lib/access";

/**
 * Server actions behind the ready-suggestion cards (#400 unit 6). They return data rather than a
 * form state: the card shows the send toast, polls it until the system claims the messages, and
 * offers "Batalkan" until then. The cards are on the CRM Ringkasan and on Studio's Hari ini.
 */

export type ReadyResult<T = Record<never, never>> = ({ ok: true } & T) | { ok: false; error: string };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const DENIED = "Akun Anda tidak punya izin untuk perubahan ini.";
const NOT_FOUND = "Data tidak ditemukan. Muat ulang halaman.";

type Context = MerchantContext & { crm: CrmDb; merchantId: string };

async function act<T>(action: CrmAction, slug: string, permissions: string[], change: (context: Context) => Promise<T>): Promise<ReadyResult<T>> {
  const context = await requireMerchant(slug);
  const merchantId = context.access.merchantId;
  // Suggestions cover every store, so staff limited to some stores cannot act on them (ADR-019).
  if (!permissions.every((p) => hasPermission(context.access, p)) || (await crmStoreScope(merchantId, context.access.membershipId))) {
    trackStaffActionDenied(action, context);
    return { ok: false, error: DENIED };
  }
  let result: T;
  try {
    result = await change({ ...context, crm: crmDb(getDb()), merchantId });
  } catch (error) {
    if (error instanceof CrmError) {
      trackStaffActionRejected(action, context, "rule");
      return { ok: false, error: error.message };
    }
    throw error;
  }
  trackStaffAction("crm", action, context);
  revalidatePath(`/admin/m/${slug}`, "layout");
  return { ok: true, ...result };
}

/**
 * "Kirim ke N orang": sends the prepared promo in the chosen approved style, by WhatsApp or by "WhatsApp dan
 * email" as one promo (#737, ADR-093). Without a `channel` it is WhatsApp, as before.
 */
export async function sendReadySuggestion(
  slug: string,
  input: { suggestionId: string; style: string; creationKey: string; channel?: "whatsapp" | "both" },
): Promise<ReadyResult<{ campaignId: string; audience: number }>> {
  if (!UUID.test(input.suggestionId) || !(input.style in STYLE_LABELS)) return { ok: false, error: NOT_FOUND };
  return act("suggestion_sent", slug, ["crm.campaign", "crm.write"], async ({ crm, merchantId, access }) => {
    const both = input.channel === "both";
    // "WhatsApp dan email" promises both, so it is refused while either cannot send (ADR-088).
    const off = both ? promoChannelOff("both") : senderModes().whatsapp === "off" ? "WhatsApp belum tersambung. Hubungi tim Servana untuk menyambungkannya." : null;
    if (off) throw new CrmError(off);
    const now = new Date();
    const suggestion = await getSuggestion(crm, merchantId, input.suggestionId, now);
    const kind = suggestion && SUGGESTION_PROMO_KIND[suggestion.kind];
    if (!suggestion || !kind) throw new CrmError("Saran ini sudah lewat. Muat ulang halaman untuk saran terbaru.");
    const key = promoStyleKey(kind, input.style as PromoStyle);
    const ready = await readyStyleKeys(crm, merchantId);
    if (!ready.has(key)) throw new CrmError("Gaya pesan ini belum disetujui WhatsApp. Pilih gaya lain.");
    const template = await ensureStyleTemplate(crm, merchantId, key);
    const emailTemplate = both ? await ensureStyleTemplate(crm, merchantId, key, "email") : null;
    const name = suggestion.kind === "birthday_week" ? "Ucapan ulang tahun" : "Ajak kembali pelanggan setia";
    const sent = await sendSuggestion(
      crm,
      merchantId,
      { suggestionId: suggestion.id, creationKey: input.creationKey, templateId: template.id, emailTemplateId: emailTemplate?.id ?? null, name },
      access.membershipId,
      now,
    );
    // People, not messages: a guest who gets both is one.
    const audience = both ? (await suggestionBothReach(crm, merchantId, suggestion, now)).audience : suggestion.audience;
    return { campaignId: sent.campaignId, audience };
  });
}

/** Whether the send can still be cancelled: until the system claims the first message. */
export async function readySendState(slug: string, campaignId: string): Promise<ReadyResult<{ state: "waiting" | "sent" | "cancelled"; recipients: number }>> {
  if (!UUID.test(campaignId)) return { ok: false, error: NOT_FOUND };
  const context = await requireMerchant(slug);
  if (!hasPermission(context.access, "crm.campaign")) return { ok: false, error: DENIED };
  const state = await promoSendState(crmDb(getDb()), context.access.merchantId, campaignId);
  if (!state) return { ok: false, error: NOT_FOUND };
  return { ok: true, state: state.status === "cancelled" ? "cancelled" : state.undoable ? "waiting" : "sent", recipients: state.recipients };
}

/** "Batalkan" on the send toast. */
export async function cancelReadySend(slug: string, campaignId: string): Promise<ReadyResult> {
  if (!UUID.test(campaignId)) return { ok: false, error: NOT_FOUND };
  return act("campaign_cancelled", slug, ["crm.campaign"], async ({ crm, merchantId }) => {
    // A promo from a ready suggestion gives its card back when nothing was claimed yet.
    await cancelSuggestionSend(crm, merchantId, campaignId);
    return {};
  });
}

/** "Ingatkan" on the points card. */
export async function switchOnReminder(slug: string, suggestionId: string): Promise<ReadyResult> {
  if (!UUID.test(suggestionId)) return { ok: false, error: NOT_FOUND };
  return act("points_reminder_switched_on", slug, ["crm.campaign"], async ({ crm, merchantId }) => {
    await switchOnPointsReminder(crm, merchantId, suggestionId);
    return {};
  });
}
