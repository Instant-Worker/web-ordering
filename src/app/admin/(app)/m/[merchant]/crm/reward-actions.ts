"use server";

import { revalidatePath } from "next/cache";
import { hasPermission } from "@/server/auth/policy";
import { requireMerchant } from "@/server/auth/session";
import { loadMenuIndex } from "@/server/crm-bridge";
import { crmDb } from "@/server/crm/db";
import { CrmError } from "@/server/crm/errors";
import { addPointsReward } from "@/server/crm/reward";
import { getDb } from "@/server/db/client";
import { trackStaffAction, trackStaffActionDenied, trackStaffActionRejected } from "@/server/telemetry/staff";
import { crmStoreScope } from "./_lib/access";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const POINTS_ERROR = "Isi poin untuk menukar hadiah dengan angka bulat, paling sedikit 1.";

export type RewardResult = { ok: true; name: string; pointsCost: number } | { ok: false; error: string };

/** "Tambah hadiah" on Poin & hadiah (#558). Points apply at every store, so it needs all of them. */
export async function addReward(slug: string, input: { dishId: string; pointsCost: string }): Promise<RewardResult> {
  const context = await requireMerchant(slug);
  const { access } = context;
  const merchantId = access.merchantId;
  if (!hasPermission(access, "crm.write") || (await crmStoreScope(merchantId, access.membershipId))) {
    trackStaffActionDenied("points_reward_added", context);
    return { ok: false, error: "Akun Anda tidak punya izin untuk perubahan ini." };
  }
  const dishId = String(input?.dishId ?? "");
  const points = String(input?.pointsCost ?? "").trim();
  if (!UUID.test(dishId)) return { ok: false, error: "Pilih item hadiah dulu." };
  if (!/^[0-9]{1,7}$/.test(points)) return { ok: false, error: POINTS_ERROR };
  const db = getDb();
  let result;
  try {
    const menu = await loadMenuIndex(db, merchantId);
    result = await addPointsReward(crmDb(db), merchantId, { dishId, pointsCost: Number(points) }, new Map(menu.dishes.map((d) => [d.id, d.name])));
  } catch (error) {
    if (error instanceof CrmError) {
      trackStaffActionRejected("points_reward_added", context, "rule");
      return { ok: false, error: error.message };
    }
    throw error;
  }
  trackStaffAction("crm", "points_reward_added", context);
  revalidatePath(`/admin/m/${slug}/crm`, "layout");
  return { ok: true, name: result.name, pointsCost: result.pointsCost };
}
