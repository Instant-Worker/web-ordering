"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import type { ActionState } from "@/components/admin/action-state";
import type { StudioAction } from "@/lib/telemetry/events";
import { hasPermission } from "@/server/auth/policy";
import { requireMerchant } from "@/server/auth/session";
import { BannerError, deleteBanner, parseBannerInput, saveBanner } from "@/server/banners/service";
import { BrandImageError } from "@/server/brand/images";
import { getDb } from "@/server/db/client";
import type { Actor } from "@/server/menu/service";
import { getObjectStorage } from "@/server/storage/object-storage";
import { trackStaffAction, trackStaffActionDenied, trackStaffActionRejected } from "@/server/telemetry/staff";

const field = (formData: FormData, name: string) => String(formData.get(name) ?? "");

async function run(action: StudioAction, slug: string, change: (actor: Actor) => Promise<void>): Promise<ActionState> {
  const context = await requireMerchant(slug);
  const { access } = context;
  if (!hasPermission(access, "menu.write")) {
    trackStaffActionDenied(action, context);
    return { error: "Akun Anda tidak punya izin mengubah banner." };
  }
  try {
    await change({ merchantId: access.merchantId, membershipId: access.membershipId });
  } catch (error) {
    if (error instanceof BannerError || error instanceof BrandImageError) {
      trackStaffActionRejected(action, context, "input");
      return { error: error.message };
    }
    throw error;
  }
  trackStaffAction("studio", action, context);
  revalidatePath(`/admin/m/${slug}/banners`);
  revalidatePath("/order", "layout");
  return { saved: Date.now() };
}

/** Creates a banner (no `id`) or saves an edit; an empty file field keeps the current image. */
export async function saveBannerAction(slug: string, _prev: ActionState, formData: FormData) {
  const state = await run("banner_saved", slug, async (actor) => {
    const input = parseBannerInput({
      name: field(formData, "name"),
      startsAt: field(formData, "startsAt"),
      endsAt: field(formData, "endsAt"),
      storeScope: field(formData, "storeScope"),
      storeIds: formData.getAll("storeIds").map(String),
      link: field(formData, "link"),
      sortOrder: field(formData, "sortOrder"),
      isActive: field(formData, "isActive"),
    });
    const file = formData.get("image");
    const bytes = file instanceof File && file.size > 0 ? new Uint8Array(await file.arrayBuffer()) : null;
    const id = field(formData, "id");
    await saveBanner(getDb(), getObjectStorage(), actor, id || null, input, bytes);
  });
  if (state.error) return state;
  redirect(`/admin/m/${slug}/banners`);
}

export async function deleteBannerAction(slug: string, _prev: ActionState, formData: FormData) {
  return run("banner_deleted", slug, async (actor) => {
    await deleteBanner(getDb(), getObjectStorage(), actor, field(formData, "id"));
  });
}
