"use server";

import { revalidatePath } from "next/cache";
import { hasPermission } from "@/server/auth/policy";
import { requireMerchant } from "@/server/auth/session";
import { setAutomationSendBy, switchAutomation } from "@/server/crm/automation-switches";
import { crmDb } from "@/server/crm/db";
import { CrmError } from "@/server/crm/errors";
import { getDb } from "@/server/db/client";
import { trackStaffAction, trackStaffActionDenied, trackStaffActionRejected } from "@/server/telemetry/staff";
import { crmStoreScope } from "./_lib/access";

export type SwitchResult = { ok: true } | { ok: false; error: string };

/** One automatic message switch on Kirim pesan (#544 point 4). Messages reach customers of every store. */
export async function switchAutomationAction(slug: string, trigger: string, on: boolean): Promise<SwitchResult> {
  const context = await requireMerchant(slug);
  const { access } = context;
  if (!hasPermission(access, "crm.campaign") || (await crmStoreScope(access.merchantId, access.membershipId))) {
    trackStaffActionDenied("automation_toggled", context);
    return { ok: false, error: "Akun Anda tidak punya izin untuk perubahan ini." };
  }
  try {
    await switchAutomation(crmDb(getDb()), access.merchantId, String(trigger ?? ""), on === true);
  } catch (error) {
    if (error instanceof CrmError) {
      trackStaffActionRejected("automation_toggled", context, "rule");
      return { ok: false, error: error.message };
    }
    throw error;
  }
  trackStaffAction("crm", "automation_toggled", context);
  revalidatePath(`/admin/m/${slug}/crm/messages`);
  return { ok: true };
}

/** "Kirim lewat" on one automatic message switch (#540): WhatsApp, email, or WhatsApp then email. */
export async function setAutomationSendByAction(slug: string, trigger: string, sendBy: string): Promise<SwitchResult> {
  const context = await requireMerchant(slug);
  const { access } = context;
  if (!hasPermission(access, "crm.campaign") || (await crmStoreScope(access.merchantId, access.membershipId))) {
    trackStaffActionDenied("automation_toggled", context);
    return { ok: false, error: "Akun Anda tidak punya izin untuk perubahan ini." };
  }
  try {
    await setAutomationSendBy(crmDb(getDb()), access.merchantId, String(trigger ?? ""), String(sendBy ?? ""));
  } catch (error) {
    if (error instanceof CrmError) {
      trackStaffActionRejected("automation_toggled", context, "rule");
      return { ok: false, error: error.message };
    }
    throw error;
  }
  trackStaffAction("crm", "automation_toggled", context);
  revalidatePath(`/admin/m/${slug}/crm/messages`);
  return { ok: true };
}
