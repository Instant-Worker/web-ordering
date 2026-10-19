"use server";

import { revalidatePath } from "next/cache";
import type { ActionState } from "@/components/admin/action-state";
import { hasPermission } from "@/server/auth/policy";
import { requireMerchant } from "@/server/auth/session";
import { getDb } from "@/server/db/client";
import { isUuid } from "@/server/menu/validation";
import { StoreError, addTables, rotateTableQr, undoTableQrRotation } from "@/server/stores/tables";
import { trackStaffAction, trackStaffActionDenied, trackStaffActionRejected } from "@/server/telemetry/staff";
import type { StudioAction } from "@/lib/telemetry/events";

async function run(action: StudioAction, slug: string, change: (actor: { merchantId: string; membershipId: string | null }) => Promise<void>): Promise<ActionState> {
  const context = await requireMerchant(slug);
  const { access } = context;
  if (!hasPermission(access, "store.write")) {
    trackStaffActionDenied(action, context);
    return { error: "Akun Anda tidak punya izin mengubah cabang." };
  }
  try {
    await change({ merchantId: access.merchantId, membershipId: access.membershipId });
  } catch (error) {
    if (error instanceof StoreError) {
      trackStaffActionRejected(action, context, "rule");
      return { error: error.message };
    }
    throw error;
  }
  trackStaffAction("studio", action, context);
  revalidatePath(`/admin/m/${slug}`, "layout");
  return { saved: Date.now() };
}

export async function addTablesAction(slug: string, _prev: ActionState, formData: FormData): Promise<ActionState> {
  const storeId = String(formData.get("storeId") ?? "");
  const countText = String(formData.get("count") ?? "").trim();
  if (!isUuid(storeId)) return { error: "Cabang tidak ditemukan." };
  if (!/^\d{1,3}$/.test(countText)) return { error: "Isi jumlah meja dengan angka." };
  return run("tables_added", slug, (actor) => addTables(getDb(), actor, storeId, Number(countText)));
}

/** "Ganti QR": the old QR stops at once; the answer lets the page offer "Batalkan". */
export async function rotateTableQrAction(slug: string, tableId: string): Promise<ActionState> {
  if (!isUuid(tableId)) return { error: "Meja tidak ditemukan." };
  return run("table_qr_rotated", slug, (actor) => rotateTableQr(getDb(), actor, tableId));
}

/** "Batalkan" on the toast after "Ganti QR": the printed QR works again. */
export async function undoTableQrAction(slug: string, tableId: string): Promise<ActionState> {
  if (!isUuid(tableId)) return { error: "Meja tidak ditemukan." };
  return run("table_qr_restored", slug, (actor) => undoTableQrRotation(getDb(), actor, tableId));
}
