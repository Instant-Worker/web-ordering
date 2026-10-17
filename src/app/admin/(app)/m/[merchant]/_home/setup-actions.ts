"use server";

import { revalidatePath } from "next/cache";
import { hasPermission } from "@/server/auth/policy";
import { requireMerchant } from "@/server/auth/session";
import { getDb } from "@/server/db/client";
import { SwitchError, switchToPayPerOrder } from "@/server/onboarding/checklist";
import { hideSetupCard } from "@/server/onboarding/profile";

export interface SwitchState {
  error?: string;
  done?: number;
}

export async function hideSetupCardAction(slug: string): Promise<void> {
  const { access } = await requireMerchant(slug);
  if (!hasPermission(access, "store.write")) return;
  await hideSetupCard(getDb(), access.merchantId);
  revalidatePath(`/admin/m/${slug}`);
}

export async function switchToPayPerOrderAction(slug: string): Promise<SwitchState> {
  const { access } = await requireMerchant(slug);
  if (!hasPermission(access, "payment.config") || !hasPermission(access, "store.write")) {
    return { error: "Akun Anda tidak punya izin mengubah cara bayar." };
  }
  try {
    const done = await switchToPayPerOrder(getDb(), { merchantId: access.merchantId, membershipId: access.membershipId });
    revalidatePath(`/admin/m/${slug}`, "layout");
    return { done };
  } catch (error) {
    if (error instanceof SwitchError) return { error: error.message };
    throw error;
  }
}
