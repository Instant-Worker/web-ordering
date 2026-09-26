"use server";

import { revalidatePath } from "next/cache";
import type { ActionState } from "@/components/admin/action-state";
import { hasPermission } from "@/server/auth/policy";
import { requireMerchant } from "@/server/auth/session";
import { getDb } from "@/server/db/client";
import type { Actor } from "@/server/menu/service";
import { StoreAccessError } from "@/server/stores/access";
import {
  DeviceConfigError,
  addDevice,
  parseNewDevice,
  parsePrinterInput,
  removePrinter,
  repairDevice,
  savePrinter,
  setDeviceChannels,
  setDeviceEnabled,
  setPrinterRoutes,
} from "@/server/stores/devices";
import { trackStaffAction, trackStaffActionDenied, trackStaffActionRejected } from "@/server/telemetry/staff";
import type { StudioAction } from "@/lib/telemetry/events";

const field = (formData: FormData, name: string) => String(formData.get(name) ?? "");
const all = (formData: FormData, name: string) => formData.getAll(name).map(String);

/** One device or printer change: checks the permission, turns refusals into a message on the form. */
async function run(action: StudioAction, slug: string, permission: string, change: (actor: Actor) => Promise<unknown>): Promise<ActionState> {
  const context = await requireMerchant(slug);
  const { access } = context;
  if (!hasPermission(access, permission)) {
    trackStaffActionDenied(action, context);
    return { error: "Akun Anda tidak punya izin untuk perubahan ini." };
  }
  try {
    await change({
      merchantId: access.merchantId,
      membershipId: access.membershipId,
    });
  } catch (error) {
    if (error instanceof DeviceConfigError || error instanceof StoreAccessError) {
      trackStaffActionRejected(action, context, error instanceof DeviceConfigError ? "rule" : "input");
      return { error: error instanceof DeviceConfigError ? error.message : "Toko tidak ditemukan." };
    }
    throw error;
  }
  trackStaffAction("studio", action, context);
  revalidatePath(`/admin/m/${slug}/stores`, "layout");
  return { saved: Date.now() };
}

export async function addDeviceAction(slug: string, _state: ActionState, formData: FormData): Promise<ActionState> {
  return run("device_added", slug, "device.manage", (actor) =>
    addDevice(
      getDb(),
      actor,
      parseNewDevice({
        storeId: field(formData, "storeId"),
        name: field(formData, "name"),
        code: field(formData, "code"),
      }),
    ),
  );
}

export async function repairDeviceAction(slug: string, _state: ActionState, formData: FormData): Promise<ActionState> {
  return run("device_repaired", slug, "device.manage", (actor) => repairDevice(getDb(), actor, field(formData, "deviceId")));
}

export async function deviceEnabledAction(slug: string, _state: ActionState, formData: FormData): Promise<ActionState> {
  return run("device_enabled_changed", slug, "device.manage", (actor) =>
    setDeviceEnabled(getDb(), actor, field(formData, "deviceId"), field(formData, "enabled") === "true"),
  );
}

export async function deviceChannelsAction(slug: string, _state: ActionState, formData: FormData): Promise<ActionState> {
  return run("device_channels_saved", slug, "device.manage", (actor) => setDeviceChannels(getDb(), actor, field(formData, "deviceId"), all(formData, "channels")));
}

export async function savePrinterAction(slug: string, _state: ActionState, formData: FormData): Promise<ActionState> {
  return run("printer_saved", slug, "store.write", (actor) =>
    savePrinter(
      getDb(),
      actor,
      parsePrinterInput({
        id: field(formData, "printerId"),
        storeId: field(formData, "storeId"),
        name: field(formData, "name"),
        role: field(formData, "role"),
        driver: field(formData, "driver"),
        connection: field(formData, "connection"),
        address: field(formData, "address"),
        paperWidthMm: field(formData, "paperWidthMm"),
        copies: field(formData, "copies"),
        isActive: formData.get("isActive") === "on" ? "true" : "false",
        opensDrawer: formData.get("opensDrawer") === "on" ? "true" : "false",
        acceptUnconfirmed: formData.get("acceptUnconfirmed") === "on" ? "true" : "false",
        deviceId: field(formData, "deviceId"),
      }),
    ),
  );
}

export async function removePrinterAction(slug: string, _state: ActionState, formData: FormData): Promise<ActionState> {
  return run("printer_removed", slug, "store.write", (actor) => removePrinter(getDb(), actor, field(formData, "storeId"), field(formData, "printerId")));
}

export async function printerRoutesAction(slug: string, _state: ActionState, formData: FormData): Promise<ActionState> {
  return run("printer_routes_saved", slug, "store.write", (actor) =>
    setPrinterRoutes(
      getDb(),
      actor,
      field(formData, "storeId"),
      field(formData, "printerId"),
      all(formData, "categoryIds"),
      all(formData, "dishIds"),
    ),
  );
}
