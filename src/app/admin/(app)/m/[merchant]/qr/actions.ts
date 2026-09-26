"use server";

import { revalidatePath } from "next/cache";
import type { ActionState } from "@/components/admin/action-state";
import { hasPermission } from "@/server/auth/policy";
import { requireMerchant } from "@/server/auth/session";
import { getDb } from "@/server/db/client";
import { isUuid } from "@/server/menu/validation";
import { StoreError, addTables, rotateTableQr } from "@/server/stores/tables";

async function run(slug: string, change: (actor: { merchantId: string; membershipId: string | null }) => Promise<void>) {
  const { access } = await requireMerchant(slug);
  if (!hasPermission(access, "store.write")) return { error: "Akun Anda tidak punya izin mengubah toko." };
  try {
    await change({ merchantId: access.merchantId, membershipId: access.membershipId });
  } catch (error) {
    if (error instanceof StoreError) return { error: error.message };
    throw error;
  }
  revalidatePath(`/admin/m/${slug}`, "layout");
  return { saved: Date.now() };
}

export async function addTablesAction(slug: string, _prev: ActionState, formData: FormData): Promise<ActionState> {
  const storeId = String(formData.get("storeId") ?? "");
  const countText = String(formData.get("count") ?? "").trim();
  if (!isUuid(storeId)) return { error: "Toko tidak ditemukan." };
  if (!/^\d{1,3}$/.test(countText)) return { error: "Isi jumlah meja dengan angka." };
  return run(slug, (actor) => addTables(getDb(), actor, storeId, Number(countText)));
}

export async function rotateTableQrAction(slug: string, _prev: ActionState, formData: FormData): Promise<ActionState> {
  const tableId = String(formData.get("tableId") ?? "");
  if (!isUuid(tableId)) return { error: "Meja tidak ditemukan." };
  return run(slug, (actor) => rotateTableQr(getDb(), actor, tableId));
}
