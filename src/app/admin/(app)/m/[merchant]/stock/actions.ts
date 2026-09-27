"use server";

import { revalidatePath } from "next/cache";
import type { ActionState } from "@/components/admin/action-state";
import { hasPermission } from "@/server/auth/policy";
import { requireMerchant, type MerchantContext } from "@/server/auth/session";
import { getDb } from "@/server/db/client";
import { MenuError, type Actor } from "@/server/menu/service";
import {
  STOCK_OUT_REASONS,
  recordStockChange,
  saveStockSettings,
  setDishTracksStock,
  type StockAction,
  type StockOutReason,
} from "@/server/menu/stock";
import { isUuid } from "@/server/menu/validation";
import { trackStaffAction, trackStaffActionDenied, trackStaffActionRejected } from "@/server/telemetry/staff";
import type { StudioAction } from "@/lib/telemetry/events";

class InputError extends Error {}

const field = (formData: FormData, name: string) => String(formData.get(name) ?? "");
function id(formData: FormData, name: string): string {
  const value = field(formData, name);
  if (!isUuid(value)) throw new InputError("Data tidak ditemukan. Muat ulang halaman.");
  return value;
}

/** Whole pieces, as typed by staff: "12", "1.000" and " 5 " are read; decimals and signs are not. */
function pieces(input: string, label: string, { allowZero = false } = {}): number {
  const digits = input.trim().replace(/[.\s]/g, "");
  if (!/^\d{1,7}$/.test(digits)) throw new InputError(`${label} harus angka bulat, misalnya 12.`);
  const value = Number(digits);
  if (!allowZero && value === 0) throw new InputError(`${label} harus lebih dari 0.`);
  return value;
}

async function run(
  action: StudioAction,
  slug: string,
  change: (context: MerchantContext & { actor: Actor }) => Promise<void>,
): Promise<ActionState> {
  const context = await requireMerchant(slug);
  if (!hasPermission(context.access, "stock.manage")) {
    trackStaffActionDenied(action, context);
    return { error: "Akun Anda tidak punya izin mengatur stok." };
  }
  const actor = { merchantId: context.access.merchantId, membershipId: context.access.membershipId };
  try {
    await change({ ...context, actor });
  } catch (error) {
    if (error instanceof InputError || error instanceof MenuError) {
      trackStaffActionRejected(action, context, error instanceof MenuError ? "rule" : "input");
      return { error: error.message };
    }
    throw error;
  }
  trackStaffAction("studio", action, context);
  revalidatePath(`/admin/m/${slug}/stock`);
  revalidatePath(`/admin/m/${slug}/menu`, "layout");
  return { saved: Date.now() };
}

export async function setTrackStockAction(slug: string, dishId: string, _prev: ActionState, formData: FormData) {
  return run("dish_stock_tracking_changed", slug, async ({ actor }) => {
    if (!isUuid(dishId)) throw new InputError("Dish tidak ditemukan.");
    await setDishTracksStock(getDb(), actor, dishId, formData.get("trackStock") === "on");
  });
}

/** Adds dishes to stock counting from the stock page's picker. */
export async function startTrackingAction(slug: string, _prev: ActionState, formData: FormData) {
  return run("dish_stock_tracking_changed", slug, async ({ actor }) => {
    const dishIds = formData.getAll("dishId").map(String);
    if (dishIds.length === 0) throw new InputError("Pilih dish yang stoknya mau dihitung.");
    for (const dishId of dishIds) {
      if (!isUuid(dishId)) throw new InputError("Dish tidak ditemukan.");
      await setDishTracksStock(getDb(), actor, dishId, true);
    }
  });
}

const ACTIONS: readonly StockAction[] = ["in", "out", "count"];

export async function recordStockAction(slug: string, _prev: ActionState, formData: FormData) {
  return run("stock_recorded", slug, async ({ actor }) => {
    const action = field(formData, "action") as StockAction;
    if (!ACTIONS.includes(action)) throw new InputError("Pilih stok masuk, keluar, atau hitung ulang.");
    const reason = field(formData, "outReason") as StockOutReason;
    await recordStockChange(getDb(), actor, {
      storeId: id(formData, "storeId"),
      dishId: id(formData, "dishId"),
      action,
      qty: pieces(field(formData, "qty"), action === "count" ? "Jumlah di rak" : "Jumlah", { allowZero: action === "count" }),
      outReason: action === "out" ? (reason in STOCK_OUT_REASONS ? reason : "other") : undefined,
      note: field(formData, "note").slice(0, 200),
    });
  });
}

export async function saveStockSettingsAction(slug: string, _prev: ActionState, formData: FormData) {
  return run("stock_settings_saved", slug, async ({ actor }) => {
    const low = field(formData, "lowStockAt");
    await saveStockSettings(getDb(), actor, {
      storeId: id(formData, "storeId"),
      dishId: id(formData, "dishId"),
      lowStockAt: low.trim() === "" ? null : pieces(low, "Batas menipis", { allowZero: true }),
      autoSoldOut: formData.get("autoSoldOut") === "on",
    });
  });
}
