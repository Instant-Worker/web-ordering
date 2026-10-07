"use server";

import { revalidatePath } from "next/cache";
import type { ActionState } from "@/components/admin/action-state";
import { hasPermission } from "@/server/auth/policy";
import { requireMerchant } from "@/server/auth/session";
import { getDb } from "@/server/db/client";
import type { Actor } from "@/server/menu/service";
import { ReservationConfigError, parseReservationSettings, saveReservationHours, saveReservationSettings } from "@/server/reservations/settings";
import { StoreAccessError } from "@/server/stores/access";
import type { HoursRange } from "@/server/stores/hours";
import { trackStaffAction, trackStaffActionDenied, trackStaffActionRejected } from "@/server/telemetry/staff";
import type { StudioAction } from "@/lib/telemetry/events";

const field = (formData: FormData, name: string) => String(formData.get(name) ?? "");

/** One reservation change: checks `store.write`, turns refusals into a message on the form. */
async function run(action: StudioAction, slug: string, change: (actor: Actor) => Promise<unknown>): Promise<ActionState> {
  const context = await requireMerchant(slug);
  const { access } = context;
  if (!hasPermission(access, "store.write")) {
    trackStaffActionDenied(action, context);
    return { error: "Akun Anda tidak punya izin untuk perubahan ini." };
  }
  try {
    await change({ merchantId: access.merchantId, membershipId: access.membershipId });
  } catch (error) {
    if (error instanceof ReservationConfigError || error instanceof StoreAccessError) {
      trackStaffActionRejected(action, context, error instanceof ReservationConfigError ? "input" : "rule");
      return { error: error instanceof ReservationConfigError ? error.message : "Toko tidak ditemukan." };
    }
    throw error;
  }
  trackStaffAction("studio", action, context);
  revalidatePath(`/admin/m/${slug}/stores`, "layout");
  return { saved: Date.now() };
}

export async function saveReservationSettingsAction(slug: string, _state: ActionState, formData: FormData): Promise<ActionState> {
  return run("reservation_settings_saved", slug, (actor) =>
    saveReservationSettings(
      getDb(),
      actor,
      field(formData, "storeId"),
      parseReservationSettings({
        enabled: formData.get("enabled") === "on",
        slotMinutes: field(formData, "slotMinutes"),
        durationMinutes: field(formData, "durationMinutes"),
        capacityMode: field(formData, "capacityMode"),
        guestsPerSlot: field(formData, "guestsPerSlot"),
        maxPartySize: field(formData, "maxPartySize"),
        maxDaysAhead: field(formData, "maxDaysAhead"),
        cancelBeforeMinutes: field(formData, "cancelBeforeMinutes"),
      }),
    ),
  );
}

/** Reads `ranges` as JSON from the hours editor. */
function readRanges(formData: FormData): HoursRange[] {
  const unreadable = () => new ReservationConfigError("Jam reservasi tidak terbaca. Muat ulang halaman.");
  let parsed: unknown;
  try {
    parsed = JSON.parse(field(formData, "ranges") || "[]");
  } catch {
    throw unreadable();
  }
  if (!Array.isArray(parsed) || parsed.length > 28) throw unreadable();
  return parsed.map((item) => {
    const range = (item ?? {}) as Record<string, unknown>;
    if (typeof range.day !== "number" || typeof range.open !== "string" || typeof range.close !== "string") throw unreadable();
    return { day: range.day, open: range.open, close: range.close };
  });
}

export async function saveReservationHoursAction(slug: string, _state: ActionState, formData: FormData): Promise<ActionState> {
  return run("reservation_hours_saved", slug, (actor) => saveReservationHours(getDb(), actor, field(formData, "storeId"), readRanges(formData)));
}
