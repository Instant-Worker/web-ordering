"use server";

import { revalidatePath } from "next/cache";
import type { ActionState } from "@/components/admin/action-state";
import { hasPermission } from "@/server/auth/policy";
import { requireMerchant } from "@/server/auth/session";
import { getDb } from "@/server/db/client";
import { BuzzerError, changeOrderBuzzer } from "@/server/order/buzzer";
import { storeReach } from "@/server/stores/reach";
import { PosFollowupError, canHandleFollowups, markPosFollowupDone, type FollowupActor } from "@/server/pos/followups";
import { trackStaffAction, trackStaffActionDenied, trackStaffActionRejected } from "@/server/telemetry/staff";
import type { StudioAction } from "@/lib/telemetry/events";

const field = (formData: FormData, name: string) => String(formData.get(name) ?? "");

async function run(action: StudioAction, slug: string, change: (actor: FollowupActor) => Promise<void>): Promise<ActionState> {
  const context = await requireMerchant(slug);
  const { access } = context;
  if (!canHandleFollowups(access)) {
    trackStaffActionDenied(action, context);
    return { error: "Akun Anda tidak punya izin membatalkan item atau pesanan." };
  }
  try {
    await change({ merchantId: access.merchantId, membershipId: access.membershipId, permissions: access.permissions });
  } catch (error) {
    if (error instanceof PosFollowupError) {
      trackStaffActionRejected(action, context, "rule");
      return { error: error.message };
    }
    throw error;
  }
  trackStaffAction("studio", action, context);
  revalidatePath(`/admin/m/${slug}/orders`);
  return { saved: Date.now() };
}

/** "Sudah diubah" on an "Ubah di POS" row (#158). */
export async function markPosFollowupAction(slug: string, _prev: ActionState, formData: FormData): Promise<ActionState> {
  return run("pos_followup_done", slug, (actor) =>
    markPosFollowupDone(getDb(), actor, { id: field(formData, "id"), storeId: field(formData, "storeId") }),
  );
}

/**
 * Staff set, change or release ("Lepas nomor") the buzzer number of an open order (R-BZ-05). Cashiers hold
 * `order.create`; the order must be at a store the staff member reaches, and the change goes to the order's log.
 */
export async function changeBuzzerAction(slug: string, _prev: ActionState, formData: FormData): Promise<ActionState> {
  const context = await requireMerchant(slug);
  const { access } = context;
  if (!hasPermission(access, "order.create")) {
    trackStaffActionDenied("order_buzzer_changed", context);
    return { error: "Akun Anda tidak punya izin mengubah nomor buzzer." };
  }
  if (!access.membershipId) return { error: "Akun Anda tidak punya izin mengubah nomor buzzer." };
  const reach = await storeReach(access.merchantId, access.membershipId);
  try {
    await changeOrderBuzzer(getDb(), {
      merchantId: access.merchantId,
      orderId: field(formData, "orderId"),
      raw: formData.has("release") ? "" : field(formData, "buzzerNumber"),
      actor: { type: "staff", membershipId: access.membershipId },
      ...(reach ? { storeIds: [...reach] } : {}),
    });
  } catch (error) {
    if (error instanceof BuzzerError) {
      trackStaffActionRejected("order_buzzer_changed", context, "rule");
      return { error: error.message };
    }
    throw error;
  }
  trackStaffAction("studio", "order_buzzer_changed", context);
  revalidatePath(`/admin/m/${slug}/orders`);
  return { saved: Date.now() };
}
