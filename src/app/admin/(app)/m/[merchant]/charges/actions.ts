"use server";

import { revalidatePath } from "next/cache";
import type { ActionState } from "@/components/admin/action-state";
import { hasPermission } from "@/server/auth/policy";
import { requireMerchant } from "@/server/auth/session";
import { getDb } from "@/server/db/client";
import type { Actor } from "@/server/menu/service";
import { isUuid } from "@/server/menu/validation";
import {
  ChargeConfigError,
  createChargeRule,
  deleteChargeRule,
  moveChargeRule,
  saveStoreChargeOverride,
  saveTotalRounding,
  updateChargeRule,
  type ChargeBase,
  type ChargeInput,
  type ChargeType,
  type Rounding,
  type TotalRounding,
} from "@/server/charges/rules";
import { parseRupiahAmount, PaymentConfigError } from "@/server/payments/methods";
import { StoreAccessError } from "@/server/stores/access";
import type { OwnChannel } from "@/server/stores/config";
import { trackStaffAction, trackStaffActionDenied, trackStaffActionRejected } from "@/server/telemetry/staff";
import type { StudioAction } from "@/lib/telemetry/events";

const field = (formData: FormData, name: string) => String(formData.get(name) ?? "");

async function run(action: StudioAction, slug: string, change: (actor: Actor) => Promise<unknown>): Promise<ActionState> {
  const context = await requireMerchant(slug);
  const { access } = context;
  if (!hasPermission(access, "charge.config")) {
    trackStaffActionDenied(action, context);
    return { error: "Akun Anda tidak punya izin mengatur pajak dan biaya." };
  }
  let notice: string | undefined;
  try {
    const result = await change({ merchantId: access.merchantId, membershipId: access.membershipId });
    if (result && typeof result === "object" && "notice" in result && typeof result.notice === "string") notice = result.notice;
  } catch (error) {
    if (error instanceof ChargeConfigError || error instanceof PaymentConfigError) {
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
  return notice ? { saved: Date.now(), notice } : { saved: Date.now() };
}

// A rule a past order was charged under is kept (#138); the form says what happened instead of "Tersimpan".
const KEPT_DELETED = "Biaya ini sudah dipakai pesanan, jadi tidak dihapus. Biaya dimatikan dan tidak dihitung lagi di pesanan baru.";
const KEPT_RESET = "Versi toko ini sudah dipakai pesanan, jadi tidak dihapus. Isinya sekarang sama dengan aturan semua toko.";

function ruleId(formData: FormData): string {
  const id = field(formData, "ruleId");
  if (!isUuid(id)) throw new ChargeConfigError("Biaya tidak ditemukan.");
  return id;
}

function readAmount(formData: FormData): Pick<ChargeInput, "rate" | "fixedAmount"> {
  const amount = field(formData, "amount").trim();
  if (!amount) throw new ChargeConfigError("Isi besar biayanya.");
  return field(formData, "amountKind") === "fixed"
    ? { rate: null, fixedAmount: parseRupiahAmount(amount, "Nominal") }
    : { rate: amount, fixedAmount: null };
}

function readChannels(formData: FormData): OwnChannel[] | null {
  const channels = formData.getAll("channels").map(String) as OwnChannel[];
  return channels.length === 0 ? [] : channels;
}

function readRule(formData: FormData): ChargeInput {
  return {
    type: field(formData, "type") as ChargeType,
    code: field(formData, "code").trim().toLowerCase(),
    name: field(formData, "name"),
    base: field(formData, "base") as ChargeBase,
    ...readAmount(formData),
    isInclusive: formData.get("isInclusive") === "on",
    channels: readChannels(formData),
    rounding: (field(formData, "rounding") || "round") as Rounding,
    isActive: formData.get("isActive") === "on",
  };
}

export async function createChargeAction(slug: string, _prev: ActionState, formData: FormData) {
  return run("charge_created", slug, (actor) => createChargeRule(getDb(), actor, { ...readRule(formData), isActive: true }));
}

export async function updateChargeAction(slug: string, _prev: ActionState, formData: FormData) {
  return run("charge_updated", slug, (actor) => updateChargeRule(getDb(), actor, ruleId(formData), readRule(formData)));
}

export async function deleteChargeAction(slug: string, _prev: ActionState, formData: FormData) {
  return run("charge_deleted", slug, async (actor) => {
    const { kept } = await deleteChargeRule(getDb(), actor, ruleId(formData));
    return kept ? { notice: KEPT_DELETED } : null;
  });
}

export async function moveChargeAction(slug: string, _prev: ActionState, formData: FormData) {
  return run("charge_moved", slug, (actor) => moveChargeRule(getDb(), actor, ruleId(formData), field(formData, "direction") === "up" ? "up" : "down"));
}

export async function saveStoreChargeAction(slug: string, _prev: ActionState, formData: FormData) {
  return run("store_charge_saved", slug, (actor) => {
    const storeId = field(formData, "storeId");
    if (!isUuid(storeId)) throw new ChargeConfigError("Toko tidak ditemukan.");
    const code = field(formData, "code");
    if (field(formData, "intent") === "reset") {
      return saveStoreChargeOverride(getDb(), actor, storeId, code, null).then(({ kept }) => (kept ? { notice: KEPT_RESET } : null));
    }
    return saveStoreChargeOverride(getDb(), actor, storeId, code, {
      name: field(formData, "name"),
      ...readAmount(formData),
      isInclusive: formData.get("isInclusive") === "on",
      channels: readChannels(formData),
      rounding: (field(formData, "rounding") || "round") as Rounding,
      isActive: formData.get("isActive") === "on",
    });
  });
}

export async function saveRoundingAction(slug: string, _prev: ActionState, formData: FormData) {
  return run("rounding_saved", slug, (actor) => {
    const storeId = field(formData, "storeId");
    if (storeId && !isUuid(storeId)) throw new ChargeConfigError("Toko tidak ditemukan.");
    const mode = field(formData, "mode");
    return saveTotalRounding(getDb(), actor, storeId || null, mode === "inherit" ? null : (mode as TotalRounding));
  });
}
