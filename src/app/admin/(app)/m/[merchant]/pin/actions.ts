"use server";

import { revalidatePath } from "next/cache";
import type { ActionState } from "@/components/admin/action-state";
import { hasPermission } from "@/server/auth/policy";
import { requireMerchant } from "@/server/auth/session";
import { getDb } from "@/server/db/client";
import { StaffError } from "@/server/staff/staff";
import { APPROVAL_PERMISSION, setOwnPin } from "@/server/staff/pin";
import type { StudioAction } from "@/lib/telemetry/events";
import { trackStaffAction, trackStaffActionDenied, trackStaffActionRejected } from "@/server/telemetry/staff";

const field = (formData: FormData, name: string) => String(formData.get(name) ?? "");

/** Staff who can approve something on Counter set their own PIN; nobody sets another's. */
async function run(action: StudioAction, slug: string, change: (actor: { merchantId: string; membershipId: string }) => Promise<unknown>): Promise<ActionState> {
  const context = await requireMerchant(slug);
  const { access } = context;
  const approves = Object.values(APPROVAL_PERMISSION).some((code) => hasPermission(access, code));
  if (!approves || !access.membershipId) {
    trackStaffActionDenied(action, context);
    return { error: "Peran Anda tidak menyetujui apa pun di kasir, jadi tidak perlu PIN." };
  }
  try {
    await change({ merchantId: access.merchantId, membershipId: access.membershipId });
  } catch (error) {
    if (error instanceof StaffError) {
      trackStaffActionRejected(action, context, "input");
      return { error: error.message };
    }
    throw error;
  }
  trackStaffAction("studio", action, context);
  revalidatePath(`/admin/m/${slug}/pin`);
  return { saved: Date.now() };
}

export async function setPinAction(slug: string, _state: ActionState, formData: FormData): Promise<ActionState> {
  return run("staff_pin_set", slug, (actor) => setOwnPin(getDb(), actor, field(formData, "pin"), field(formData, "confirm")));
}
