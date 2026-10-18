"use server";

import { revalidatePath } from "next/cache";
import type { ActionState } from "@/components/admin/action-state";
import type { StudioAction } from "@/lib/telemetry/events";
import { hasPermission } from "@/server/auth/policy";
import { requireMerchant } from "@/server/auth/session";
import { getDb } from "@/server/db/client";
import { CostAccessError, createCost, deleteCost, parseCostInput, updateCost } from "@/server/pnl/costs";
import type { ReportScope } from "@/server/reports/scope";
import { storeReach } from "@/server/stores/reach";
import { trackStaffAction, trackStaffActionDenied, trackStaffActionRejected } from "@/server/telemetry/staff";

const NO_ACCESS = "Akun Anda tidak punya izin mencatat biaya operasional.";
const NOT_YOURS = "Biaya ini tidak bisa Anda ubah: cabangnya di luar akses Anda, atau biaya sudah dihapus. Muat ulang halaman.";

/** Every cost change: `report.read` and `expense.manage`, then the staff member's stores (ADR-052). */
async function run(
  action: StudioAction,
  slug: string,
  change: (input: { scope: ReportScope; membershipId: string | null }) => Promise<string | null>,
): Promise<ActionState> {
  const context = await requireMerchant(slug);
  const { access } = context;
  if (!hasPermission(access, "report.read") || !hasPermission(access, "expense.manage")) {
    trackStaffActionDenied(action, context);
    return { error: NO_ACCESS };
  }
  const reach = await storeReach(access.merchantId, access.membershipId);
  const scope: ReportScope = { merchantId: access.merchantId, storeIds: reach ? [...reach] : null };
  try {
    const error = await change({ scope, membershipId: access.membershipId });
    if (error) {
      trackStaffActionRejected(action, context, "input");
      return { error };
    }
  } catch (error) {
    if (error instanceof CostAccessError) {
      trackStaffActionRejected(action, context, "rule");
      return { error: NOT_YOURS };
    }
    throw error;
  }
  trackStaffAction("studio", action, context);
  revalidatePath(`/admin/m/${slug}/costs`);
  revalidatePath(`/admin/m/${slug}/profit`);
  return { saved: Date.now() };
}

const fields = (formData: FormData) =>
  Object.fromEntries(["store", "category", "description", "amount", "recurrence", "startsOn", "endsOn"].map((key) => [key, String(formData.get(key) ?? "")]));

/** Adds a cost, or changes one when `costId` is given. */
export async function saveCostAction(slug: string, costId: string | null, _prev: ActionState, formData: FormData): Promise<ActionState> {
  return run("operating_cost_saved", slug, async ({ scope, membershipId }) => {
    const parsed = parseCostInput(fields(formData));
    if (!parsed.ok) return parsed.error;
    const db = getDb();
    if (costId) await updateCost(db, scope, membershipId, costId, parsed.value);
    else await createCost(db, scope, membershipId, parsed.value);
    return null;
  });
}

export async function deleteCostAction(slug: string, costId: string): Promise<ActionState> {
  return run("operating_cost_deleted", slug, async ({ scope, membershipId }) => {
    const deleted = await deleteCost(getDb(), scope, membershipId, costId);
    if (!deleted) throw new CostAccessError("nothing to delete");
    return null;
  });
}
