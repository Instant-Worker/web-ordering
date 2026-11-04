"use server";

import { revalidatePath } from "next/cache";
import type { ActionState } from "@/components/admin/action-state";
import type { StudioAction } from "@/lib/telemetry/events";
import { hasPermission } from "@/server/auth/policy";
import { requireMerchant } from "@/server/auth/session";
import { getDb } from "@/server/db/client";
import { explainMatch, ReconError, undoExplained, type ReconActor } from "@/server/recon/level1";
import { storeReach } from "@/server/stores/reach";
import { trackStaffAction, trackStaffActionDenied, trackStaffActionRejected } from "@/server/telemetry/staff";

/** Notes are for people with `recon.upload` (the owner by default); seeing the page asks `recon.read`. */
async function run(action: StudioAction, slug: string, change: (actor: ReconActor) => Promise<void>): Promise<ActionState> {
  const context = await requireMerchant(slug);
  const { access } = context;
  if (!hasPermission(access, "recon.read") || !hasPermission(access, "recon.upload")) {
    trackStaffActionDenied(action, context);
    return { error: "Akun Anda tidak punya izin menandai selisih rekonsiliasi." };
  }
  if (!access.membershipId) return { error: "Akun Anda tidak punya izin menandai selisih rekonsiliasi." };
  const reach = await storeReach(access.merchantId, access.membershipId);
  try {
    await change({ merchantId: access.merchantId, storeIds: reach ? [...reach] : null, membershipId: access.membershipId });
  } catch (error) {
    if (error instanceof ReconError) {
      trackStaffActionRejected(action, context, "rule");
      return { error: error.message };
    }
    throw error;
  }
  trackStaffAction("studio", action, context);
  revalidatePath(`/admin/m/${slug}/reconciliation`);
  return { saved: Date.now() };
}

export async function explainAction(slug: string, matchKey: string, _prev: ActionState, formData: FormData): Promise<ActionState> {
  const note = formData.get("note");
  return run("recon_explained", slug, (actor) => explainMatch(getDb(), actor, matchKey, typeof note === "string" ? note : null));
}

export async function undoExplainAction(slug: string, matchKey: string, _prev: ActionState, formData: FormData): Promise<ActionState> {
  const note = formData.get("note");
  return run("recon_explained_undone", slug, (actor) => undoExplained(getDb(), actor, matchKey, typeof note === "string" ? note : null));
}
