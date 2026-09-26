"use server";

import { revalidatePath } from "next/cache";
import type { ActionState } from "@/components/admin/action-state";
import { hasPermission } from "@/server/auth/policy";
import { requireMerchant } from "@/server/auth/session";
import { BrandError, isBrandImageSlot, parseBrandInput, saveBrand, setBrandImage, setStoreCover } from "@/server/brand/brand";
import { BrandImageError } from "@/server/brand/images";
import { getDb } from "@/server/db/client";
import type { Actor } from "@/server/menu/service";
import { getObjectStorage } from "@/server/storage/object-storage";
import { trackStaffAction, trackStaffActionDenied, trackStaffActionRejected } from "@/server/telemetry/staff";
import type { StudioAction } from "@/lib/telemetry/events";

const field = (formData: FormData, name: string) => String(formData.get(name) ?? "");

async function run(
  action: StudioAction,
  slug: string,
  permission: "brand.manage" | "store.write",
  change: (actor: Actor) => Promise<void>,
): Promise<ActionState> {
  const context = await requireMerchant(slug);
  const { access } = context;
  if (!hasPermission(access, permission)) {
    trackStaffActionDenied(action, context);
    return { error: permission === "brand.manage" ? "Akun Anda tidak punya izin mengubah brand." : "Akun Anda tidak punya izin mengubah toko." };
  }
  try {
    await change({ merchantId: access.merchantId, membershipId: access.membershipId });
  } catch (error) {
    if (error instanceof BrandError || error instanceof BrandImageError) {
      trackStaffActionRejected(action, context, "input");
      return { error: error.message };
    }
    throw error;
  }
  trackStaffAction("studio", action, context);
  // Brand colours and names show on every page of the merchant, in Studio and in Servana Order.
  revalidatePath(`/admin/m/${slug}`, "layout");
  revalidatePath("/order", "layout");
  return { saved: Date.now() };
}

function storage() {
  const configured = getObjectStorage();
  if (!configured) throw new BrandError("Upload gambar belum diaktifkan di server ini.");
  return configured;
}

async function fileBytes(formData: FormData): Promise<Uint8Array | null> {
  if (field(formData, "intent") === "remove") return null;
  const file = formData.get("image");
  if (!(file instanceof File) || file.size === 0) throw new BrandError("Pilih file gambar dulu.");
  return new Uint8Array(await file.arrayBuffer());
}

export async function saveBrandAction(slug: string, _prev: ActionState, formData: FormData) {
  return run("brand_saved", slug, "brand.manage", async (actor) => {
    const form: Record<string, string> = {};
    for (const [key, value] of formData.entries()) if (typeof value === "string") form[key] = value;
    const version = Number(field(formData, "version"));
    if (!Number.isInteger(version) || version < 0) throw new BrandError("Muat ulang halaman lalu coba lagi.");
    await saveBrand(getDb(), actor, parseBrandInput(form), version);
  });
}

export async function brandImageAction(slug: string, _prev: ActionState, formData: FormData) {
  return run("brand_image_saved", slug, "brand.manage", async (actor) => {
    const slot = field(formData, "slot");
    if (!isBrandImageSlot(slot)) throw new BrandError("Jenis gambar tidak dikenal.");
    await setBrandImage(getDb(), storage(), actor, slot, await fileBytes(formData));
  });
}

export async function storeCoverAction(slug: string, _prev: ActionState, formData: FormData) {
  return run("store_cover_saved", slug, "store.write", async (actor) => {
    await setStoreCover(getDb(), storage(), actor, field(formData, "storeId"), await fileBytes(formData));
  });
}
