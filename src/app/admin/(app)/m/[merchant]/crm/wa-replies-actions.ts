"use server";

import { revalidatePath } from "next/cache";
import { hasPermission } from "@/server/auth/policy";
import { requireMerchant } from "@/server/auth/session";
import { getDb } from "@/server/db/client";
import { setWaRepliesOn } from "@/server/whatsapp/inbound/settings";
import { trackStaffAction, trackStaffActionDenied } from "@/server/telemetry/staff";
import { crmStoreScope } from "./_lib/access";

export type WaRepliesResult = { ok: true } | { ok: false; error: string };

/** "Balas pesan tamu di WhatsApp" (ADR-091): one switch for the merchant, so staff limited to some stores cannot flip it. */
export async function setWaRepliesAction(slug: string, on: boolean): Promise<WaRepliesResult> {
  const context = await requireMerchant(slug);
  const { access } = context;
  if (!hasPermission(access, "crm.campaign") || (await crmStoreScope(access.merchantId, access.membershipId))) {
    trackStaffActionDenied("automation_toggled", context);
    return { ok: false, error: "Akun Anda tidak punya izin untuk perubahan ini." };
  }
  await setWaRepliesOn(getDb(), access.merchantId, on === true);
  trackStaffAction("crm", "automation_toggled", context);
  revalidatePath(`/admin/m/${slug}/crm/messages`);
  return { ok: true };
}
