"use server";

import { revalidatePath } from "next/cache";
import type { ActionState } from "@/components/admin/action-state";
import { hasPermission } from "@/server/auth/policy";
import { requireMerchant } from "@/server/auth/session";
import { getDb } from "@/server/db/client";
import { HighlightError, saveFeatured, savePairingRule, saveSchedule, type ScheduleTarget } from "@/server/menu/highlights";
import type { Actor } from "@/server/menu/service";
import { isUuid } from "@/server/menu/validation";
import type { HoursRange } from "@/server/stores/hours";
import { trackStaffAction, trackStaffActionDenied, trackStaffActionRejected } from "@/server/telemetry/staff";
import type { StudioAction } from "@/lib/telemetry/events";

const field = (formData: FormData, name: string) => String(formData.get(name) ?? "");

async function run(action: StudioAction, slug: string, change: (actor: Actor) => Promise<void>): Promise<ActionState> {
  const context = await requireMerchant(slug);
  const { access } = context;
  if (!hasPermission(access, "menu.write")) {
    trackStaffActionDenied(action, context);
    return { error: "Akun Anda tidak punya izin mengubah menu." };
  }
  try {
    await change({ merchantId: access.merchantId, membershipId: access.membershipId });
  } catch (error) {
    if (error instanceof HighlightError) {
      trackStaffActionRejected(action, context, "rule");
      return { error: error.message };
    }
    throw error;
  }
  trackStaffAction("studio", action, context);
  revalidatePath(`/admin/m/${slug}/menu`, "layout");
  return { saved: Date.now() };
}

/** "" means every store. */
function scope(formData: FormData): string | null {
  const storeId = field(formData, "storeId");
  if (!storeId) return null;
  if (!isUuid(storeId)) throw new HighlightError("Toko tidak ditemukan.");
  return storeId;
}

function jsonList(raw: string, message: string): unknown[] {
  try {
    const parsed = JSON.parse(raw);
    if (Array.isArray(parsed) && parsed.length <= 40) return parsed;
  } catch {
    // falls through
  }
  throw new HighlightError(message);
}

export async function saveFeaturedAction(slug: string, _prev: ActionState, formData: FormData) {
  return run("featured_dishes_saved", slug, (actor) => {
    const storeId = scope(formData);
    if (field(formData, "intent") === "reset") return saveFeatured(getDb(), actor, storeId, null);
    const ids = jsonList(field(formData, "dishIds") || "[]", "Daftar item tidak terbaca. Muat ulang halaman.").map(String);
    return saveFeatured(getDb(), actor, storeId, ids);
  });
}

export async function savePairingAction(slug: string, _prev: ActionState, formData: FormData) {
  return run("dish_pairings_saved", slug, (actor) => {
    const when = field(formData, "whenCategoryId");
    return savePairingRule(getDb(), actor, when, formData.getAll("suggestCategoryIds").map(String));
  });
}

export async function saveScheduleAction(slug: string, _prev: ActionState, formData: FormData) {
  return run("menu_schedule_saved", slug, (actor) => {
    const storeId = scope(formData);
    const categoryId = field(formData, "categoryId");
    const dishId = field(formData, "dishId");
    const target: ScheduleTarget = categoryId ? { categoryId } : { dishId };
    if (field(formData, "intent") === "reset") return saveSchedule(getDb(), actor, target, storeId, null);
    const ranges = jsonList(field(formData, "ranges") || "[]", "Jadwal tidak terbaca. Muat ulang halaman.").map((item) => {
      const r = item as Record<string, unknown>;
      if (typeof r.day !== "number" || typeof r.open !== "string" || typeof r.close !== "string") {
        throw new HighlightError("Jadwal tidak terbaca. Muat ulang halaman.");
      }
      return { day: r.day, open: r.open, close: r.close } satisfies HoursRange;
    });
    return saveSchedule(getDb(), actor, target, storeId, ranges);
  });
}
