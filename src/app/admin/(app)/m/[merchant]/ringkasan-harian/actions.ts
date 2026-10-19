"use server";

import { revalidatePath } from "next/cache";
import type { ActionState } from "@/components/admin/action-state";
import type { StudioAction } from "@/lib/telemetry/events";
import { getDb } from "@/server/db/client";
import { isUuid } from "@/server/menu/validation";
import { dispatchOwnerSummaryMessages, queueSample } from "@/server/owner-summary/job";
import { sampleBlockedReason, summaryPreview, whatsAppConnection } from "@/server/owner-summary/preview";
import { addRecipient, parseSendTime, removeRecipient, resendConsent, saveSetting, SummaryError } from "@/server/owner-summary/settings";
import { configuredSender } from "@/server/crm/messaging";
import { trackStaffAction, trackStaffActionRejected } from "@/server/telemetry/staff";
import { requireSummaryAccess } from "./access";

type Context = Awaited<ReturnType<typeof requireSummaryAccess>>;

async function run(action: StudioAction, slug: string, change: (context: Context) => Promise<unknown>): Promise<ActionState> {
  // Staff without report.read across every store get a 404 here, as on the page.
  const context = await requireSummaryAccess(slug);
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
  return run("owner_summary_saved", slug, ({ access, actor }) => saveSetting(getDb(), access.merchantId, actor, { enabled, sendTime }));
}

export async function addSummaryRecipientAction(slug: string, _prev: ActionState, formData: FormData): Promise<ActionState> {
  return run("owner_summary_recipient_added", slug, ({ access, actor }) =>
    addRecipient(getDb(), access.merchantId, actor, { name: formData.get("name"), phone: formData.get("phone") }),
  );
}

/** "Nomor saya": the person's own number, under the name on their account. */
export async function addOwnSummaryNumberAction(slug: string, _prev: ActionState, formData: FormData): Promise<ActionState> {
  return run("owner_summary_recipient_added", slug, ({ user, access, actor }) =>
    addRecipient(getDb(), access.merchantId, actor, { name: user.fullName, phone: formData.get("phone"), self: true }),
  );
}

export async function resendSummaryConsentAction(slug: string, recipientId: string): Promise<ActionState> {
  if (!isUuid(recipientId)) return { error: "Penerima tidak ditemukan." };
  return run("owner_summary_consent_resent", slug, ({ access, actor }) => resendConsent(getDb(), access.merchantId, actor, recipientId));
}

export async function removeSummaryRecipientAction(slug: string, recipientId: string): Promise<ActionState> {
  if (!isUuid(recipientId)) return { error: "Penerima tidak ditemukan." };
  return run("owner_summary_recipient_removed", slug, ({ access, actor }) => removeRecipient(getDb(), access.merchantId, actor, recipientId));
}

/** "Kirim contoh": the previewed message to one recipient who agreed, sent right away. */
export async function sendSummarySampleAction(slug: string, _prev: ActionState, formData: FormData): Promise<ActionState> {
  const recipientId = String(formData.get("recipient") ?? "");
  const nonce = String(formData.get("nonce") ?? "");
  if (!isUuid(recipientId)) return { error: "Pilih penerima yang sudah setuju.", field: "recipient" };
  if (!/^[A-Za-z0-9_-]{16,64}$/.test(nonce)) return { error: "Muat ulang halaman, lalu coba lagi." };
  return run("owner_summary_sample_sent", slug, async ({ access, actor }) => {
    // Someone else's number is for the owner or staff.manage; anyone else only their own confirmed number (#259).
    if (!actor.canManageAll && !actor.membershipId) throw new SummaryError("Anda hanya bisa mengirim contoh ke nomor Anda sendiri.", "recipient");
    // After the access check in run(): someone who may not use the page learns nothing about WhatsApp.
    const notReady = sampleBlockedReason(whatsAppConnection());
    if (notReady) throw new SummaryError(notReady);
    const db = getDb();
    const preview = await summaryPreview(db, access.merchantId);
    const id = await queueSample(db, access.merchantId, recipientId, preview.content, nonce, new Date(), actor.canManageAll ? undefined : actor.membershipId!);
    if (!id) {
      throw new SummaryError(
        actor.canManageAll ? "Contoh ini sudah dikirim, atau penerima belum setuju." : "Contoh hanya bisa dikirim ke nomor Anda sendiri yang sudah setuju.",
        "recipient",
      );
    }
    await dispatchOwnerSummaryMessages(db, configuredSender(), new Date(), process.env, { ids: [id] });
  });
}
