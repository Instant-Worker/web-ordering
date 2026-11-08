"use server";

import { revalidatePath } from "next/cache";
import type { ActionState } from "@/components/admin/action-state";
import type { StudioAction } from "@/lib/telemetry/events";
import { getOrderInterpreter } from "@/server/ai/order-agent";
import { getDb } from "@/server/db/client";
import { isUuid } from "@/server/menu/validation";
import { parseCap, requestMoreQuota, saveStoreQuotas, type QuotaChannel } from "@/server/robot/quota";
import { ReaderError, runTrial, trialsLeft, type TrialResult } from "@/server/robot/trial";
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
  const ways = formData.getAll("ways").filter((v): v is string => typeof v === "string");
  return run("robot_offers_saved", slug, "/tawaran", ({ access }) => saveOfferRules(getDb(), access.merchantId, formData.get("offerLevel"), categoryIds, ways, formData.get("split") ?? undefined, { rupiah: formData.get("thresholdRupiah"), reward: formData.get("thresholdReward") }));
}

export async function saveWebAction(slug: string, _prev: ActionState, formData: FormData): Promise<ActionState> {
  const ids = (name: string) => new Set(formData.getAll(name).filter((v): v is string => typeof v === "string" && isUuid(v)));
  return run("robot_web_saved", slug, "/web", ({ access }) => saveWebSwitches(getDb(), access.merchantId, ids("store"), ids("staff")));
}

const isChannel = (value: string): value is QuotaChannel => value === "wa" || value === "web";

export async function saveStoreQuotasAction(slug: string, channel: QuotaChannel, _prev: ActionState, formData: FormData): Promise<ActionState> {
  if (!isChannel(channel)) return { error: "Kanal tidak dikenal." };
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
  return run("robot_quota_saved", slug, "/kuota", ({ access }) => saveStoreQuotas(getDb(), access.merchantId, caps, channel));
}

export async function requestMoreQuotaAction(slug: string, channel: QuotaChannel): Promise<ActionState> {
  if (!isChannel(channel)) return { error: "Kanal tidak dikenal." };
  return run("robot_quota_requested", slug, "/kuota", ({ access }) => requestMoreQuota(getDb(), access.merchantId, channel));
}

export interface TrialState {
  error?: string;
  result?: TrialResult;
  /** Tries left today, after this one. */
  left?: number;
}

/** One message read by the real reader against one branch's menu. Orders nothing and spends no guest quota (ROB-04). */
export async function runTrialAction(slug: string, _prev: TrialState, formData: FormData): Promise<TrialState> {
  const context = await requireWaOrderWrite(slug);
  const storeId = formData.get("storeId");
  if (typeof storeId !== "string" || !isUuid(storeId)) return { error: "Pilih cabang." };
  const reader = getOrderInterpreter(process.env);
  if (!reader) return { error: "Pembaca model belum dinyalakan di server ini, jadi belum ada yang bisa dicoba." };
  const db = getDb();
  let result;
  try {
    result = await runTrial(db, context.access.merchantId, storeId, formData.get("text"), reader);
  } catch (error) {
    if (error instanceof RobotSettingsError) {
      trackStaffActionRejected("robot_trial_run", context, error.kind);
      return { error: error.message };
    }
    // Only a failed model call is "try again" (the try was given back); a database or migration error is the server's to show.
    if (error instanceof ReaderError) return { error: "Model tidak menjawab. Coba lagi sebentar lagi." };
    throw error;
  }
  trackStaffAction("studio", "robot_trial_run", context);
  return { result, left: await trialsLeft(db, context.access.merchantId) };
}
