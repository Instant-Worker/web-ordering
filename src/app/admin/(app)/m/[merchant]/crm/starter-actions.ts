"use server";

import { revalidatePath } from "next/cache";
import { hasPermission } from "@/server/auth/policy";
import { requireMerchant } from "@/server/auth/session";
import { loadMenuIndex, loadRewardBlocks } from "@/server/crm-bridge";
import { crmDb } from "@/server/crm/db";
import { CrmError } from "@/server/crm/errors";
import { PROGRAM_MODES, applyStarterPack, undoSetupRun, type ProgramMode } from "@/server/crm/starter";
import { getDb } from "@/server/db/client";
import { trackStaffAction, trackStaffActionDenied, trackStaffActionRejected } from "@/server/telemetry/staff";
import { crmStoreScope } from "./_lib/access";
import { readyStylesNow } from "./_lib/starter";

const DENIED = "Akun Anda tidak punya izin untuk perubahan ini.";
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export type StarterResult = { ok: true; runId: string; triggers?: string[] } | { ok: false; error: string };

/** "Pakai pengaturan yang disarankan" (#400 unit 8). The programme applies at every store, so it needs all of them. */
export async function applyStarter(slug: string, input: { mode: string; dishId: string; creationKey: string }): Promise<StarterResult> {
  const context = await requireMerchant(slug);
  const { access } = context;
  const merchantId = access.merchantId;
  if (!hasPermission(access, "crm.write") || (await crmStoreScope(merchantId, access.membershipId))) {
    trackStaffActionDenied("starter_pack_applied", context);
    return { ok: false, error: DENIED };
  }
  const mode = String(input?.mode ?? "");
  const dishId = String(input?.dishId ?? "");
  if (!(PROGRAM_MODES as readonly string[]).includes(mode) || !UUID.test(dishId)) {
    return { ok: false, error: "Pilih item hadiah dulu." };
  }
  const db = getDb();
  const crm = crmDb(db);
  let runId: string;
  let triggers: string[];
  try {
    const [menu, readyStyles, unavailableDishes] = await Promise.all([loadMenuIndex(db, merchantId), readyStylesNow(crm, merchantId), loadRewardBlocks(db, merchantId)]);
    const run = await applyStarterPack(
      crm,
      merchantId,
      { mode: mode as ProgramMode, dishId, creationKey: String(input.creationKey ?? ""), createdBy: access.membershipId, readyStyles },
      { dishNames: new Map(menu.dishes.map((d) => [d.id, d.name])), unavailableDishes },
    );
    runId = run.id;
    triggers = run.applied.triggers ?? [];
  } catch (error) {
    if (error instanceof CrmError) {
      trackStaffActionRejected("starter_pack_applied", context, "rule");
      return { ok: false, error: error.message };
    }
    throw error;
  }
  trackStaffAction("crm", "starter_pack_applied", context);
  revalidatePath(`/admin/m/${slug}/crm`, "layout");
  // Hari ini shows the pack too (#544).
  revalidatePath(`/admin/m/${slug}`);
  return { ok: true, runId, triggers };
}

/** "Batalkan" on the toast and in Riwayat. */
export async function undoStarter(slug: string, runId: string): Promise<StarterResult> {
  const context = await requireMerchant(slug);
  const { access } = context;
  const merchantId = access.merchantId;
  if (!hasPermission(access, "crm.write") || (await crmStoreScope(merchantId, access.membershipId))) {
    trackStaffActionDenied("starter_pack_undone", context);
    return { ok: false, error: DENIED };
  }
  if (!UUID.test(String(runId ?? ""))) return { ok: false, error: "Pengaturan ini tidak ditemukan." };
  try {
    await undoSetupRun(crmDb(getDb()), merchantId, runId, access.membershipId);
  } catch (error) {
    if (error instanceof CrmError) {
      trackStaffActionRejected("starter_pack_undone", context, "rule");
      return { ok: false, error: error.message };
    }
    throw error;
  }
  trackStaffAction("crm", "starter_pack_undone", context);
  revalidatePath(`/admin/m/${slug}/crm`, "layout");
  // Hari ini shows the pack too (#544).
  revalidatePath(`/admin/m/${slug}`);
  return { ok: true, runId };
}
