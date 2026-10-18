"use server";

import { revalidatePath } from "next/cache";
import type { ActionState } from "@/components/admin/action-state";
import { requireMerchant } from "@/server/auth/session";
import { getDb } from "@/server/db/client";
import { PosFollowupError, canHandleFollowups, markPosFollowupDone } from "@/server/pos/followups";
import { trackStaffAction, trackStaffActionDenied, trackStaffActionRejected } from "@/server/telemetry/staff";

/** "Sudah diubah" on an "Ubah di POS" row (#158). */
export async function markPosFollowupAction(slug: string, _prev: ActionState, formData: FormData): Promise<ActionState> {
  const context = await requireMerchant(slug);
  const { access } = context;
  if (!canHandleFollowups(access)) {
    trackStaffActionDenied("pos_followup_done", context);
    return { error: "Akun Anda tidak punya izin membatalkan item atau pesanan." };
  }
  try {
    await markPosFollowupDone(
      getDb(),
      { merchantId: access.merchantId, membershipId: access.membershipId, permissions: access.permissions },
      { id: String(formData.get("id") ?? ""), storeId: String(formData.get("storeId") ?? "") },
    );
  } catch (error) {
    if (error instanceof PosFollowupError) {
      trackStaffActionRejected("pos_followup_done", context, "rule");
      return { error: error.message };
    }
    throw error;
  }
  trackStaffAction("studio", "pos_followup_done", context);
  revalidatePath(`/admin/m/${slug}/orders`);
  return { saved: Date.now() };
}
