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

const field = (formData: FormData, name: string) => String(formData.get(name) ?? "");
const all = (formData: FormData, name: string) => formData.getAll(name).map(String);

/** One device or printer change: checks the permission, turns refusals into a message on the form. */
async function run(slug: string, permission: string, change: (actor: Actor) => Promise<unknown>): Promise<ActionState> {
  const { access } = await requireMerchant(slug);
  if (!hasPermission(access, permission)) return { error: "Akun Anda tidak punya izin untuk perubahan ini." };
  try {
    await change({
      merchantId: access.merchantId,
      membershipId: access.membershipId,
    });
  } catch (error) {
    if (error instanceof DeviceConfigError) return { error: error.message };
    if (error instanceof StoreAccessError) return { error: "Toko tidak ditemukan." };
    throw error;
  }
  revalidatePath(`/admin/m/${slug}/stores`, "layout");
  return { saved: Date.now() };
}

export async function addDeviceAction(slug: string, _state: ActionState, formData: FormData): Promise<ActionState> {
  return run(slug, "device.manage", (actor) =>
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
  return run(slug, "device.manage", (actor) => repairDevice(getDb(), actor, field(formData, "deviceId")));
}

export async function deviceEnabledAction(slug: string, _state: ActionState, formData: FormData): Promise<ActionState> {
  return run(slug, "device.manage", (actor) =>
    setDeviceEnabled(getDb(), actor, field(formData, "deviceId"), field(formData, "enabled") === "true"),
  );
}

export async function deviceChannelsAction(slug: string, _state: ActionState, formData: FormData): Promise<ActionState> {
  return run(slug, "device.manage", (actor) => setDeviceChannels(getDb(), actor, field(formData, "deviceId"), all(formData, "channels")));
}

export async function savePrinterAction(slug: string, _state: ActionState, formData: FormData): Promise<ActionState> {
  return run(slug, "store.write", (actor) =>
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
  return run(slug, "store.write", (actor) => removePrinter(getDb(), actor, field(formData, "storeId"), field(formData, "printerId")));
}

export async function printerRoutesAction(slug: string, _state: ActionState, formData: FormData): Promise<ActionState> {
  return run(slug, "store.write", (actor) =>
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
