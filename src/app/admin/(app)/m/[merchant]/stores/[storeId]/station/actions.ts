"use server";

import { revalidatePath } from "next/cache";
import type { ActionState } from "@/components/admin/action-state";
import { hasPermission } from "@/server/auth/policy";
import { requireMerchant } from "@/server/auth/session";
import { getDb } from "@/server/db/client";
import type { Actor } from "@/server/menu/service";
import { StoreAccessError } from "@/server/stores/access";
import { DeviceConfigError } from "@/server/stores/devices";
import { removePrintStation, savePrintStation, setStationRoutes } from "@/server/stores/print-stations";
import { trackStaffAction, trackStaffActionDenied, trackStaffActionRejected } from "@/server/telemetry/staff";
import type { StudioAction } from "@/lib/telemetry/events";

const field = (formData: FormData, name: string) => String(formData.get(name) ?? "");
const all = (formData: FormData, name: string) => formData.getAll(name).map(String);

/** One station change (ADR-110): needs `device.manage`, and turns a refusal into a message on the form. */
async function run(action: StudioAction, slug: string, change: (actor: Actor) => Promise<string | void>): Promise<ActionState> {
  const context = await requireMerchant(slug);
  const { access } = context;
  if (!hasPermission(access, "device.manage")) {
    trackStaffActionDenied(action, context);
    return { error: "Akun Anda tidak punya izin untuk perubahan ini." };
  }
  let notice: string | void;
  try {
    notice = await change({ merchantId: access.merchantId, membershipId: access.membershipId });
  } catch (error) {
    if (error instanceof DeviceConfigError || error instanceof StoreAccessError) {
      trackStaffActionRejected(action, context, error instanceof DeviceConfigError ? "rule" : "input");
      return { error: error instanceof DeviceConfigError ? error.message : "Toko tidak ditemukan." };
    }
    throw error;
  }
  trackStaffAction("studio", action, context);
  revalidatePath(`/admin/m/${slug}/stores`, "layout");
  return { saved: Date.now(), ...(notice ? { notice } : {}) };
}

/** Adds a station (no `stationId`) or renames one. */
export async function saveStationAction(slug: string, _state: ActionState, formData: FormData): Promise<ActionState> {
  return run("print_station_saved", slug, async (actor) => {
    await savePrintStation(getDb(), actor, { id: field(formData, "stationId") || null, storeId: field(formData, "storeId"), name: field(formData, "name") });
  });
}

export async function removeStationAction(slug: string, _state: ActionState, formData: FormData): Promise<ActionState> {
  return run("print_station_removed", slug, async (actor) => {
    const outcome = await removePrintStation(getDb(), actor, field(formData, "storeId"), field(formData, "stationId"));
    return outcome === "deactivated" ? "Station dinonaktifkan. Riwayat cetaknya tetap tersimpan." : "Station dihapus.";
  });
}

export async function stationRoutesAction(slug: string, _state: ActionState, formData: FormData): Promise<ActionState> {
  return run("print_station_routes_saved", slug, async (actor) => {
    await setStationRoutes(getDb(), actor, field(formData, "storeId"), field(formData, "stationId"), all(formData, "categoryIds"), all(formData, "dishIds"));
    return "Penugasan tersimpan. Berlaku untuk pesanan berikutnya.";
  });
}
