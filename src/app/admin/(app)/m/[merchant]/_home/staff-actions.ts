"use server";

import { revalidatePath } from "next/cache";
import type { ActionState } from "@/components/admin/action-state";
import { hasPermission } from "@/server/auth/policy";
import { requireMerchant } from "@/server/auth/session";
import { getDb } from "@/server/db/client";
import { isUuid } from "@/server/menu/validation";
import { handBackToAgent } from "@/server/order/wa/staff-queue";
import { storeReach } from "@/server/stores/reach";
import { trackStaffAction } from "@/server/telemetry/staff";

/** "Kembalikan ke agen" on the guests-waiting card: for who reads the branch's orders (`report.read`), in their branches. */
export async function handBackWaGuestAction(slug: string, conversationId: string): Promise<ActionState> {
  const context = await requireMerchant(slug);
  if (!hasPermission(context.access, "report.read") || !isUuid(conversationId)) return { error: "Percakapan tidak ditemukan." };
  const reach = await storeReach(context.access.merchantId, context.access.membershipId);
  if (!(await handBackToAgent(getDb(), context.access.merchantId, reach, conversationId))) return { error: "Percakapan ini sudah dikembalikan atau bukan di cabang Anda." };
  trackStaffAction("studio", "wa_order_handed_back", context);
  revalidatePath(`/admin/m/${slug}`);
  return { saved: Date.now() };
}
