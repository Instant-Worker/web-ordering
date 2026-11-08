"use server";

import { revalidatePath } from "next/cache";
import type { ActionState } from "@/components/admin/action-state";
import type { AdvanceResult, BoardState } from "@/components/kds/KdsBoard";
import { hasPermission } from "@/server/auth/policy";
import { requireMerchant } from "@/server/auth/session";
import { getDb } from "@/server/db/client";
import { advanceTicket, canUseKds, loadBoardData, saveThresholds } from "@/server/kds/board";
import { KdsScreenError, createScreen } from "@/server/kds/screens";
import { isUuid } from "@/server/menu/validation";
import { accessibleStoreIds, StoreAccessError } from "@/server/stores/access";
import { DeviceConfigError, repairDevice, setDeviceEnabled } from "@/server/stores/devices";

const field = (formData: FormData, name: string) => String(formData.get(name) ?? "");

/** The staff member behind this call, and whether they may use the kitchen screen of the store. */
async function kitchenCaller(slug: string, storeId: string) {
  const { access } = await requireMerchant(slug);
  if (!isUuid(storeId)) return null;
  const reach = await accessibleStoreIds(getDb(), access.merchantId, access.membershipId);
  return canUseKds(access.permissions, storeId, reach, access.viaPlatform) ? access : null;
}

export async function loadStaffBoard(slug: string, storeId: string): Promise<BoardState> {
  const access = await kitchenCaller(slug, storeId);
  if (!access) throw new Error("forbidden");
  return loadBoardData(getDb(), access.merchantId, storeId);
}

export async function advanceStaffTicket(slug: string, storeId: string, orderId: string): Promise<AdvanceResult> {
  const access = await kitchenCaller(slug, storeId);
  if (!access) return { ok: false, error: "Akun Anda tidak punya izin memakai layar dapur di cabang ini." };
  const db = getDb();
  if (!isUuid(orderId)) return { ok: false, error: "Pesanan ini sudah tidak ada di dapur." };
  try {
    const result = await advanceTicket(db, {
      merchantId: access.merchantId,
      storeId,
      orderId,
      membershipId: access.membershipId,
      permissions: access.permissions,
    });
    const board = await loadBoardData(db, access.merchantId, storeId);
    return result.moved ? { ok: true, board } : { ok: false, error: "Pesanan ini sudah tidak ada di dapur atau belum waktunya dimasak.", board };
  } catch {
    return { ok: false, error: "Tiket belum berubah karena ada gangguan di server. Coba ketuk lagi." };
  }
}

/** Runs a settings change for staff holding `permission`, turning refusals into a message on the form. */
async function manage(slug: string, permission: string, change: (access: Awaited<ReturnType<typeof requireMerchant>>["access"]) => Promise<string | null | void>): Promise<ActionState> {
  const { access } = await requireMerchant(slug);
  if (!hasPermission(access, permission)) return { error: "Akun Anda tidak punya izin untuk perubahan ini." };
  try {
    const problem = await change(access);
    if (problem) return { error: problem };
  } catch (error) {
    if (error instanceof KdsScreenError || error instanceof DeviceConfigError) return { error: error.message };
    if (error instanceof StoreAccessError) return { error: "Cabang tidak ditemukan." };
    throw error;
  }
  revalidatePath(`/admin/m/${slug}/kds`);
  return { saved: Date.now() };
}

export async function saveThresholdsAction(slug: string, _state: ActionState, formData: FormData): Promise<ActionState> {
  const storeId = field(formData, "storeId");
  return manage(slug, "store.write", async (access) => {
    const reach = await accessibleStoreIds(getDb(), access.merchantId, access.membershipId);
    if (!isUuid(storeId) || (reach && !reach.has(storeId))) return "Cabang tidak ditemukan.";
    // Counter does not read these two columns (migration 0162), so the store's config version is not bumped.
    return saveThresholds(getDb(), access.merchantId, storeId, { warnMin: Number(field(formData, "warnMin")), lateMin: Number(field(formData, "lateMin")) });
  });
}

export async function createScreenAction(slug: string, _state: ActionState, formData: FormData): Promise<ActionState> {
  return manage(slug, "device.manage", async (access) => {
    await createScreen(getDb(), { merchantId: access.merchantId, membershipId: access.membershipId }, { storeId: field(formData, "storeId"), name: field(formData, "name") });
  });
}

export async function repairScreenAction(slug: string, _state: ActionState, formData: FormData): Promise<ActionState> {
  return manage(slug, "device.manage", async (access) => {
    await repairDevice(getDb(), { merchantId: access.merchantId, membershipId: access.membershipId }, field(formData, "deviceId"));
  });
}

export async function screenEnabledAction(slug: string, _state: ActionState, formData: FormData): Promise<ActionState> {
  return manage(slug, "device.manage", async (access) => {
    await setDeviceEnabled(getDb(), { merchantId: access.merchantId, membershipId: access.membershipId }, field(formData, "deviceId"), field(formData, "enabled") === "1");
  });
}
