"use server";

import { revalidatePath } from "next/cache";
import type { ActionState } from "@/components/admin/action-state";
import { hasPermission } from "@/server/auth/policy";
import { requireMerchant } from "@/server/auth/session";
import { getDb } from "@/server/db/client";
import { BuzzerError, changeOrderBuzzer } from "@/server/order/buzzer";
import { storeReach } from "@/server/stores/reach";
import { trackStaffAction, trackStaffActionDenied, trackStaffActionRejected } from "@/server/telemetry/staff";

const field = (formData: FormData, name: string) => String(formData.get(name) ?? "");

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
