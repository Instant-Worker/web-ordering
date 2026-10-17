"use server";

import { revalidatePath } from "next/cache";
import type { ActionState } from "@/components/admin/action-state";
import type { StudioAction } from "@/lib/telemetry/events";
import { SIGNALS, type Signal } from "@/lib/anomaly/rules";
import {
  AnomalyError,
  labelShift,
  parseLabel,
  parseThreshold,
  refreshShiftAnomalies,
  setThresholds,
  type LabelActor,
} from "@/server/anomaly/shifts";
import { hasPermission } from "@/server/auth/policy";
import { requireMerchant } from "@/server/auth/session";
import { getDb } from "@/server/db/client";
import { isUuid } from "@/server/menu/validation";
import { addDays, isDate } from "@/server/reports/filters";
import { storeReach } from "@/server/stores/reach";
import { trackStaffAction, trackStaffActionDenied, trackStaffActionRejected } from "@/server/telemetry/staff";

/** Labels and recomputes are the owner's: `report.read` to see the page and `staff.manage` to judge staff. */
async function run(action: StudioAction, slug: string, change: (actor: LabelActor) => Promise<unknown>): Promise<ActionState> {
  const context = await requireMerchant(slug);
  const { access } = context;
  if (!hasPermission(access, "report.read") || !hasPermission(access, "staff.manage")) {
    trackStaffActionDenied(action, context);
    return { error: "Akun Anda tidak punya izin menilai shift." };
  }
  const reach = await storeReach(access.merchantId, access.membershipId);
  try {
    await change({ merchantId: access.merchantId, storeIds: reach ? [...reach] : null, membershipId: access.membershipId, canLabel: true });
  } catch (error) {
    if (error instanceof AnomalyError) {
      trackStaffActionRejected(action, context, "rule");
      return { error: error.message, ...(error.field ? { field: error.field } : {}) };
    }
    throw error;
  }
  trackStaffAction("studio", action, context);
  revalidatePath(`/admin/m/${slug}/anomalies`, "layout");
  return { saved: Date.now() };
}

export async function labelShiftAction(slug: string, shiftId: string, _prev: ActionState, formData: FormData): Promise<ActionState> {
  if (!isUuid(shiftId)) return { error: "Shift tidak ditemukan." };
  let label;
  try {
    label = parseLabel(formData.get("label"));
  } catch {
    return { error: "Pilih Wajar atau Perlu dicek." };
  }
  return run("shift_anomaly_labeled", slug, (actor) => labelShift(getDb(), actor, shiftId, label));
}

/** Works the scores of the shown range out again, after a fix to Counter data or to the rules. */
export async function recomputeShiftsAction(slug: string, _prev: ActionState, formData: FormData): Promise<ActionState> {
  const from = String(formData.get("from") ?? "");
  const to = String(formData.get("to") ?? "");
  if (!isDate(from) || !isDate(to) || from > to || from < addDays(to, -92)) return { error: "Pilih rentang paling lama 93 hari." };
  return run("shift_anomalies_recomputed", slug, async (actor) => {
    await refreshShiftAnomalies(getDb(), { merchantId: actor.merchantId, storeIds: actor.storeIds, from, to, recompute: true, limit: 5000 });
  });
}

/** After a threshold change the last weeks are scored again, so the list shows what the new values flag. */
async function rescoreRecent(actor: LabelActor) {
  const to = new Date().toISOString().slice(0, 10);
  await refreshShiftAnomalies(getDb(), { merchantId: actor.merchantId, storeIds: null, from: addDays(to, -30), to, recompute: true, limit: 5000 });
}

export async function saveThresholdsAction(slug: string, _prev: ActionState, formData: FormData): Promise<ActionState> {
  const next: Partial<Record<Signal, number>> = {};
  for (const signal of SIGNALS) {
    try {
      next[signal] = parseThreshold(signal, formData.get(signal));
    } catch (error) {
      if (error instanceof AnomalyError) return { error: error.message, field: signal };
      throw error;
    }
  }
  return run("shift_anomaly_thresholds_saved", slug, async (actor) => {
    if ((await setThresholds(getDb(), actor, next)).length) await rescoreRecent(actor);
  });
}

export async function resetThresholdsAction(slug: string): Promise<ActionState> {
  return run("shift_anomaly_thresholds_reset", slug, async (actor) => {
    if ((await setThresholds(getDb(), actor, Object.fromEntries(SIGNALS.map((s) => [s, null])))).length) await rescoreRecent(actor);
  });
}
