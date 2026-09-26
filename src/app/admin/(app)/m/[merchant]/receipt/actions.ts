"use server";

import { revalidatePath } from "next/cache";
import type { ActionState } from "@/components/admin/action-state";
import type { UploadResult } from "@/components/admin/ReceiptTemplateEditor";
import { hasPermission } from "@/server/auth/policy";
import { requireMerchant } from "@/server/auth/session";
import { getDb } from "@/server/db/client";
import { saveReceiptTemplate, TemplateError, uploadReceiptImage } from "@/server/receipts/template";
import type { Actor } from "@/server/menu/service";
import { trackStaffAction, trackStaffActionDenied, trackStaffActionRejected } from "@/server/telemetry/staff";
import type { StudioAction } from "@/lib/telemetry/events";

class InputError extends TemplateError {}

async function run<T>(action: StudioAction, slug: string, change: (actor: Actor) => Promise<T>): Promise<T | { error: string }> {
  const context = await requireMerchant(slug);
  const { access } = context;
  if (!hasPermission(access, "brand.manage")) {
    trackStaffActionDenied(action, context);
    return { error: "Akun Anda tidak punya izin mengubah tampilan struk." };
  }
  let result: T;
  try {
    result = await change({ merchantId: access.merchantId, membershipId: access.membershipId });
  } catch (error) {
    if (error instanceof TemplateError) {
      trackStaffActionRejected(action, context, error instanceof InputError ? "input" : "rule");
      return { error: error.message };
    }
    throw error;
  }
  trackStaffAction("studio", action, context);
  return result;
}

export async function saveReceiptTemplateAction(slug: string, _prev: ActionState, formData: FormData): Promise<ActionState> {
  return run("receipt_template_saved", slug, async (who) => {
    const version = Number(formData.get("version"));
    let blocks: unknown;
    try {
      blocks = JSON.parse(String(formData.get("blocks") ?? ""));
    } catch {
      throw new InputError("Template struk tidak terbaca. Muat ulang halaman lalu coba lagi.");
    }
    if (!Number.isInteger(version) || version < 0) throw new InputError("Muat ulang halaman lalu coba lagi.");
    await saveReceiptTemplate(getDb(), who, blocks, version);
    revalidatePath(`/admin/m/${slug}/receipt`);
    return { saved: Date.now() };
  });
}

export async function uploadReceiptImageAction(slug: string, formData: FormData): Promise<UploadResult> {
  return run("receipt_image_uploaded", slug, async (who) => {
    const file = formData.get("image");
    if (!(file instanceof File) || file.size === 0) throw new InputError("Pilih file gambar dulu.");
    return uploadReceiptImage(getDb(), who, new Uint8Array(await file.arrayBuffer()), formData.get("style") === "photo" ? "photo" : "logo");
  });
}
