"use server";

import { revalidatePath } from "next/cache";
import type { ActionState } from "@/components/admin/action-state";
import type { StudioAction } from "@/lib/telemetry/events";
import { getDb } from "@/server/db/client";
import { isUuid } from "@/server/menu/validation";
import { parseCap, requestMoreQuota, saveStoreQuotas } from "@/server/robot/quota";
import { RobotSettingsError, saveCharacter, saveOfferRules, saveWebSwitches } from "@/server/robot/settings";
import { trackStaffAction, trackStaffActionRejected } from "@/server/telemetry/staff";
import { requireWaOrderWrite } from "./access";

type Context = Awaited<ReturnType<typeof requireWaOrderWrite>>;

async function run(action: StudioAction, slug: string, tab: string, change: (context: Context) => Promise<unknown>): Promise<ActionState> {
  const context = await requireWaOrderWrite(slug);
  try {
    await change(context);
  } catch (error) {
    if (error instanceof RobotSettingsError) {
      trackStaffActionRejected(action, context, error.kind);
      return { error: error.message, ...(error.field ? { field: error.field } : {}) };
    }
    throw error;
  }
  trackStaffAction("studio", action, context);
  revalidatePath(`/admin/m/${slug}/kak-servi${tab}`);
  return { saved: Date.now() };
}

export async function saveCharacterAction(slug: string, _prev: ActionState, formData: FormData): Promise<ActionState> {
  return run("robot_character_saved", slug, "/karakter", ({ access }) => saveCharacter(getDb(), access.merchantId, formData.get("displayName")));
}

export async function saveOfferRulesAction(slug: string, _prev: ActionState, formData: FormData): Promise<ActionState> {
  const categoryIds = formData.getAll("excluded").filter((v): v is string => typeof v === "string" && isUuid(v));
  return run("robot_offers_saved", slug, "/tawaran", ({ access }) => saveOfferRules(getDb(), access.merchantId, formData.get("offerLevel"), categoryIds));
}

export async function saveWebAction(slug: string, _prev: ActionState, formData: FormData): Promise<ActionState> {
  const ids = new Set(formData.getAll("store").filter((v): v is string => typeof v === "string" && isUuid(v)));
  return run("robot_web_saved", slug, "/web", ({ access }) => saveWebSwitches(getDb(), access.merchantId, ids));
}

export async function saveStoreQuotasAction(slug: string, _prev: ActionState, formData: FormData): Promise<ActionState> {
  const caps = new Map<string, number | null>();
  for (const [key, value] of formData.entries()) {
    const id = key.startsWith("cap-") ? key.slice(4) : "";
    if (!isUuid(id)) continue;
    try {
      caps.set(id, parseCap(value));
    } catch (error) {
      if (error instanceof RobotSettingsError) return { error: error.message, field: key };
      throw error;
    }
  }
  return run("robot_quota_saved", slug, "/kuota", ({ access }) => saveStoreQuotas(getDb(), access.merchantId, caps));
}

export async function requestMoreQuotaAction(slug: string): Promise<ActionState> {
  return run("robot_quota_requested", slug, "/kuota", ({ access }) => requestMoreQuota(getDb(), access.merchantId));
}
