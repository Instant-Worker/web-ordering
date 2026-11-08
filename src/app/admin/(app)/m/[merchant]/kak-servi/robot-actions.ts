"use server";

import { revalidatePath } from "next/cache";
import type { ActionState } from "@/components/admin/action-state";
import type { StudioAction } from "@/lib/telemetry/events";
import { BrandImageError } from "@/server/brand/images";
import { getObjectStorage } from "@/server/storage/object-storage";
import { getOrderInterpreter } from "@/server/ai/order-agent";
import { getDb } from "@/server/db/client";
import { refreshMenuBook, saveMenuBookSetting } from "@/server/order/wa/menu-book-store";
import { isUuid } from "@/server/menu/validation";
import { deleteBundle, saveBundle } from "@/server/robot/bundles";
import { parseCap, requestMoreQuota, saveStoreQuotas, type QuotaChannel } from "@/server/robot/quota";
import { ReaderError, runTrial, trialsLeft, type TrialResult } from "@/server/robot/trial";
import { RobotSettingsError, saveCharacter, saveOfferRules, saveWaEnabled, setRobotAvatar, saveWebSwitches } from "@/server/robot/settings";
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
    if (error instanceof BrandImageError) {
      trackStaffActionRejected(action, context, "input");
      return { error: error.message };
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

/** Sets or removes (`intent=remove`) the picture guests see for Kak Servi; the same upload as brand images. */
export async function saveAvatarAction(slug: string, _prev: ActionState, formData: FormData): Promise<ActionState> {
  return run("robot_avatar_saved", slug, "/karakter", async ({ access }) => {
    const storage = getObjectStorage();
    if (!storage) throw new RobotSettingsError("Upload gambar belum diaktifkan di server ini.");
    let bytes: Uint8Array | null = null;
    if (formData.get("intent") !== "remove") {
      const file = formData.get("image");
      if (!(file instanceof File) || file.size === 0) throw new RobotSettingsError("Pilih file gambar dulu.", "image", "input");
      bytes = new Uint8Array(await file.arrayBuffer());
    }
    await setRobotAvatar(getDb(), storage, access.merchantId, bytes);
  });
}

export async function saveOfferRulesAction(slug: string, _prev: ActionState, formData: FormData): Promise<ActionState> {
  const categoryIds = formData.getAll("excluded").filter((v): v is string => typeof v === "string" && isUuid(v));
  const ways = formData.getAll("ways").filter((v): v is string => typeof v === "string");
  return run("robot_offers_saved", slug, "/tawaran", ({ access }) => saveOfferRules(getDb(), access.merchantId, formData.get("offerLevel"), categoryIds, ways, formData.get("split") ?? undefined, { rupiah: formData.get("thresholdRupiah"), reward: formData.get("thresholdReward") }));
}

/** Kak Servi's name and offers in the WhatsApp order chat, on or off for the merchant (ROB-05g). */
export async function saveWaKakServiAction(slug: string, _prev: ActionState, formData: FormData): Promise<ActionState> {
  return run("robot_wa_saved", slug, "/tawaran", ({ access }) => saveWaEnabled(getDb(), access.merchantId, formData.get("waEnabled") === "on"));
}

export async function saveBundleAction(slug: string, _prev: ActionState, formData: FormData): Promise<ActionState> {
  return run("robot_bundle_saved", slug, "/tawaran", ({ access }) => saveBundle(getDb(), access.merchantId, formData.get("bundleDishId"), formData.getAll("componentDishIds")));
}

export async function deleteBundleAction(slug: string, _prev: ActionState, formData: FormData): Promise<ActionState> {
  return run("robot_bundle_removed", slug, "/tawaran", ({ access }) => deleteBundle(getDb(), access.merchantId, formData.get("id")));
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

/** Draws the menu book of one store now, even when nothing changed (ROB-14). */
export async function buildMenuBookAction(slug: string, storeId: string): Promise<ActionState> {
  return run("robot_menu_book_built", slug, "", async ({ access }) => {
    if (!isUuid(storeId)) throw new RobotSettingsError("Cabang tidak ditemukan.");
    const result = await refreshMenuBook(getDb(), getObjectStorage(), { merchantId: access.merchantId, storeId, force: true });
    if (result.outcome === "skipped") throw new RobotSettingsError("Cabang ini belum punya cara pesan untuk tamu.");
    if (result.outcome === "failed") throw new RobotSettingsError(result.error ?? "Buku menu gagal dibuat.");
  });
}

/** Saves the style of one branch's menu book (A to D) and, for style D, the dish shown large. It applies to the next book. */
export async function saveMenuBookStyleAction(slug: string, storeId: string, _prev: ActionState, formData: FormData): Promise<ActionState> {
  return run("robot_menu_book_style_saved", slug, "", async ({ access }) => {
    if (!isUuid(storeId)) throw new RobotSettingsError("Cabang tidak ditemukan.");
    const featured = formData.get("featuredDishId");
    const result = await saveMenuBookSetting(getDb(), access.merchantId, storeId, { style: String(formData.get("style") ?? ""), featuredDishId: typeof featured === "string" && isUuid(featured) ? featured : null });
    if (!result.ok) throw new RobotSettingsError(result.error);
  });
}
