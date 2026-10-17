"use server";

import { revalidatePath } from "next/cache";
import type { ActionState } from "@/components/admin/action-state";
import type { StudioAction } from "@/lib/telemetry/events";
import { getDb } from "@/server/db/client";
import { isUuid } from "@/server/menu/validation";
import { dispatchOwnerSummaryMessages, queueSample } from "@/server/owner-summary/job";
import { summaryPreview, whatsAppConnection } from "@/server/owner-summary/preview";
import { addRecipient, parseSendTime, removeRecipient, resendConsent, saveSetting, SummaryError } from "@/server/owner-summary/settings";
import { configuredSender } from "@/server/crm/messaging";
import { trackStaffAction, trackStaffActionDenied, trackStaffActionRejected } from "@/server/telemetry/staff";
import { requireSummaryAccess } from "./access";

type Context = Awaited<ReturnType<typeof requireSummaryAccess>>;

async function run(action: StudioAction, slug: string, change: (context: Context) => Promise<unknown>): Promise<ActionState> {
  const context = await requireSummaryAccess(slug);
  if (!context.canManage) {
    trackStaffActionDenied(action, context);
    return { error: "Hanya pemilik atau staf yang mengelola semua cabang yang bisa mengatur ringkasan harian." };
  }
  try {
    await change(context);
  } catch (error) {
    if (error instanceof SummaryError) {
      trackStaffActionRejected(action, context, "rule");
      return { error: error.message, ...(error.field ? { field: error.field } : {}) };
    }
    throw error;
  }
  trackStaffAction("studio", action, context);
  revalidatePath(`/admin/m/${slug}/ringkasan-harian`);
  return { saved: Date.now() };
}

export async function saveSummarySettingAction(slug: string, _prev: ActionState, formData: FormData): Promise<ActionState> {
  let sendTime: string | null;
  try {
    sendTime = parseSendTime(formData.get("sendTime"));
  } catch (error) {
    if (error instanceof SummaryError) return { error: error.message, field: error.field };
    throw error;
  }
  const enabled = formData.get("enabled") === "on";
  return run("owner_summary_saved", slug, ({ access }) => saveSetting(getDb(), access.merchantId, access.membershipId, { enabled, sendTime }));
}

export async function addSummaryRecipientAction(slug: string, _prev: ActionState, formData: FormData): Promise<ActionState> {
  return run("owner_summary_recipient_added", slug, ({ access }) =>
    addRecipient(getDb(), access.merchantId, access.membershipId, { name: formData.get("name"), phone: formData.get("phone") }),
  );
}

export async function resendSummaryConsentAction(slug: string, recipientId: string): Promise<ActionState> {
  if (!isUuid(recipientId)) return { error: "Penerima tidak ditemukan." };
  return run("owner_summary_consent_resent", slug, ({ access }) => resendConsent(getDb(), access.merchantId, recipientId));
}

export async function removeSummaryRecipientAction(slug: string, recipientId: string): Promise<ActionState> {
  if (!isUuid(recipientId)) return { error: "Penerima tidak ditemukan." };
  return run("owner_summary_recipient_removed", slug, ({ access }) => removeRecipient(getDb(), access.merchantId, recipientId));
}

/** "Kirim contoh": the previewed message to one recipient who agreed, sent right away. */
export async function sendSummarySampleAction(slug: string, _prev: ActionState, formData: FormData): Promise<ActionState> {
  const recipientId = String(formData.get("recipient") ?? "");
  const nonce = String(formData.get("nonce") ?? "");
  if (!isUuid(recipientId)) return { error: "Pilih penerima yang sudah setuju.", field: "recipient" };
  if (!/^[A-Za-z0-9_-]{16,64}$/.test(nonce)) return { error: "Muat ulang halaman, lalu coba lagi." };
  if (!whatsAppConnection().connected) return { error: "Belum bisa dikirim karena WhatsApp belum tersambung." };
  return run("owner_summary_sample_sent", slug, async ({ access }) => {
    const db = getDb();
    const preview = await summaryPreview(db, access.merchantId);
    const id = await queueSample(db, access.merchantId, recipientId, preview.content, nonce);
    if (!id) throw new SummaryError("Contoh ini sudah dikirim, atau penerima belum setuju.", "recipient");
    await dispatchOwnerSummaryMessages(db, configuredSender(), new Date(), process.env, { ids: [id] });
  });
}
