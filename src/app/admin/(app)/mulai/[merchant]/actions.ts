"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { hasPermission } from "@/server/auth/policy";
import { requireMerchant } from "@/server/auth/session";
import { getDb } from "@/server/db/client";
import { ProfileError, parseBusinessProfile, saveBusinessProfile } from "@/server/onboarding/profile";
import { trackServer } from "@/server/telemetry/posthog";
import { staffActor } from "@/server/telemetry/staff";

export interface ProfileState {
  error?: string;
}

export async function saveProfileAction(slug: string, _prev: ProfileState, formData: FormData): Promise<ProfileState> {
  const context = await requireMerchant(slug);
  const { access } = context;
  if (!hasPermission(access, "store.write")) return { error: "Akun Anda tidak punya izin mengubah cabang. Minta pemilik usaha mengisi ini." };
  let profile;
  try {
    profile = parseBusinessProfile({
      businessType: formData.get("businessType"),
      storeBand: formData.get("storeBand"),
      guestChannels: formData.getAll("guestChannels"),
      firstStoreName: formData.get("firstStoreName"),
    });
    await saveBusinessProfile(getDb(), { merchantId: access.merchantId, membershipId: access.membershipId }, profile);
  } catch (error) {
    if (error instanceof ProfileError) return { error: error.message };
    throw error;
  }
  trackServer(
    "studio.onboarding_profile_saved",
    { merchant_id: access.merchantId, business_type: profile.businessType, store_band: profile.storeBand, guest_channels: profile.guestChannels.join(",") },
    staffActor(context),
  );
  revalidatePath(`/admin/m/${slug}`, "layout");
  // Step 3 ("Masukkan menu") follows in the next PR of this stack; until then, the menu editor.
  redirect(`/admin/m/${slug}/menu`);
}
