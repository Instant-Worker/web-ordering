"use server";

import { revalidatePath } from "next/cache";
import type { ActionState } from "@/components/admin/action-state";
import type { UploadResult } from "@/components/admin/ReceiptTemplateEditor";
import { hasPermission } from "@/server/auth/policy";
import { requireMerchant } from "@/server/auth/session";
import { getDb } from "@/server/db/client";
import { saveReceiptTemplate, TemplateError, uploadReceiptImage } from "@/server/receipts/template";

async function actor(slug: string) {
  const { access } = await requireMerchant(slug);
  if (!hasPermission(access, "brand.manage")) return null;
  return { merchantId: access.merchantId, membershipId: access.membershipId };
}

export async function saveReceiptTemplateAction(slug: string, _prev: ActionState, formData: FormData): Promise<ActionState> {
  const who = await actor(slug);
  if (!who) return { error: "Akun Anda tidak punya izin mengubah tampilan struk." };
  const version = Number(formData.get("version"));
  let blocks: unknown;
  try {
    blocks = JSON.parse(String(formData.get("blocks") ?? ""));
  } catch {
    return { error: "Template struk tidak terbaca. Muat ulang halaman lalu coba lagi." };
  }
  if (!Number.isInteger(version) || version < 0) return { error: "Muat ulang halaman lalu coba lagi." };
  try {
    await saveReceiptTemplate(getDb(), who, blocks, version);
  } catch (error) {
    if (error instanceof TemplateError) return { error: error.message };
    throw error;
  }
  revalidatePath(`/admin/m/${slug}/receipt`);
  return { saved: Date.now() };
}

export async function uploadReceiptImageAction(slug: string, formData: FormData): Promise<UploadResult> {
  const who = await actor(slug);
  if (!who) return { error: "Akun Anda tidak punya izin mengubah tampilan struk." };
  const file = formData.get("image");
  if (!(file instanceof File) || file.size === 0) return { error: "Pilih file gambar dulu." };
  try {
    return await uploadReceiptImage(getDb(), who, new Uint8Array(await file.arrayBuffer()), formData.get("style") === "photo" ? "photo" : "logo");
  } catch (error) {
    if (error instanceof TemplateError) return { error: error.message };
    throw error;
  }
}
