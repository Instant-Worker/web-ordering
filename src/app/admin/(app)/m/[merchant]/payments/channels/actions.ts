"use server";

import { revalidatePath } from "next/cache";
import type { ActionState } from "@/components/admin/action-state";
import { hasPermission } from "@/server/auth/policy";
import { requireMerchant } from "@/server/auth/session";
import { getDb } from "@/server/db/client";
import { isUuid } from "@/server/menu/validation";
import { PaymentConfigError } from "@/server/payments/methods";
import { copyStorePayChannels, saveStorePayChannels } from "@/server/payments/pay-channels";
import { StoreAccessError } from "@/server/stores/access";
import { isPayChannel, type PayChannelSetting } from "@/lib/payments/pay-channels";
import { trackStaffAction, trackStaffActionDenied, trackStaffActionRejected } from "@/server/telemetry/staff";
import type { StudioAction } from "@/lib/telemetry/events";

type Actor = Parameters<typeof saveStorePayChannels>[1];

async function run(action: StudioAction, slug: string, change: (actor: Actor) => Promise<void>): Promise<ActionState> {
  const context = await requireMerchant(slug);
  const { access } = context;
  if (!hasPermission(access, "payment.config")) {
    trackStaffActionDenied(action, context);
    return { error: "Akun Anda tidak punya izin mengatur pembayaran." };
  }
  try {
    await change({ merchantId: access.merchantId, membershipId: access.membershipId });
  } catch (error) {
    if (error instanceof PaymentConfigError) {
      trackStaffActionRejected(action, context, "rule");
      return { error: error.message };
    }
    if (error instanceof StoreAccessError) {
      trackStaffActionRejected(action, context, "input");
      return { error: "Toko tidak ditemukan." };
    }
    throw error;
  }
  trackStaffAction("studio", action, context);
  revalidatePath(`/admin/m/${slug}`, "layout");
  return { saved: Date.now() };
}

const unreadable = new PaymentConfigError("Data cara bayar tidak terbaca. Muat ulang halaman.");

function readList(raw: string): PayChannelSetting[] {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw unreadable;
  }
  if (!Array.isArray(parsed) || parsed.length > 10) throw unreadable;
  return parsed.map((item) => {
    const row = item as Record<string, unknown>;
    if (!isPayChannel(row.channel) || typeof row.enabled !== "boolean") throw unreadable;
    return { channel: row.channel, enabled: row.enabled };
  });
}

export async function savePayChannelsAction(slug: string, _prev: ActionState, formData: FormData) {
  const storeId = String(formData.get("storeId") ?? "");
  return run("store_pay_channels_saved", slug, async (actor) => {
    if (!isUuid(storeId)) throw new StoreAccessError("Toko tidak ditemukan.");
    await saveStorePayChannels(getDb(), actor, storeId, readList(String(formData.get("list") ?? "")));
  });
}

export async function copyPayChannelsAction(slug: string, _prev: ActionState, formData: FormData) {
  const from = String(formData.get("fromStoreId") ?? "");
  const to = formData.getAll("toStoreId").map(String);
  return run("store_pay_channels_copied", slug, async (actor) => {
    if (!isUuid(from) || !to.every(isUuid)) throw new StoreAccessError("Toko tidak ditemukan.");
    await copyStorePayChannels(getDb(), actor, from, to);
  });
}
