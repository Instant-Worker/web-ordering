"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import type { ActionState } from "@/components/admin/action-state";
import type { StudioAction } from "@/lib/telemetry/events";
import { hasPermission } from "@/server/auth/policy";
import { requireMerchant } from "@/server/auth/session";
import { getDb } from "@/server/db/client";
import type { Actor } from "@/server/menu/service";
import { parseRupiahAmount, PaymentConfigError } from "@/server/payments/methods";
import { createPromotion, PromotionConfigError, setPromotionActive, updatePromotion, type PromotionInput } from "@/server/promotions/admin";
import { PROMOTION_KINDS, type PromotionKind } from "@/server/promotions/engine";
import { trackStaffAction, trackStaffActionDenied, trackStaffActionRejected } from "@/server/telemetry/staff";

const field = (formData: FormData, name: string) => String(formData.get(name) ?? "").trim();
const list = (formData: FormData, name: string) => formData.getAll(name).map(String).filter(Boolean);

async function run<T>(action: StudioAction, slug: string, change: (actor: Actor) => Promise<T>): Promise<{ error: string } | { value: T }> {
  const context = await requireMerchant(slug);
  const { access } = context;
  if (!hasPermission(access, "promotion.manage")) {
    trackStaffActionDenied(action, context);
    return { error: "Akun Anda tidak punya izin mengatur promo." };
  }
  try {
    const value = await change({ merchantId: access.merchantId, membershipId: access.membershipId });
    trackStaffAction("studio", action, context);
    revalidatePath(`/admin/m/${slug}/promotions`, "layout");
    return { value };
  } catch (error) {
    if (error instanceof PromotionConfigError || error instanceof PaymentConfigError) {
      trackStaffActionRejected(action, context, "rule");
      return { error: error.message };
    }
    throw error;
  }
}

function rupiah(formData: FormData, name: string, label: string): number | null {
  return parseRupiahAmount(field(formData, name), label);
}

function whole(formData: FormData, name: string, label: string): number | null {
  const raw = field(formData, name);
  if (!raw) return null;
  if (!/^\d{1,7}$/.test(raw)) throw new PromotionConfigError(`${label} diisi angka bulat.`);
  return Number(raw);
}

function required<T>(value: T | null, message: string): T {
  if (value === null) throw new PromotionConfigError(message);
  return value;
}

/** The promo as the form describes it; fields of other kinds are ignored. */
function readPromotion(formData: FormData): PromotionInput {
  const kind = field(formData, "kind") as PromotionKind;
  if (!PROMOTION_KINDS.includes(kind)) throw new PromotionConfigError("Pilih jenis promo.");
  const percentMode = field(formData, "valueMode") !== "amount";

  let valueType: PromotionInput["valueType"] = "percent";
  let value = 0;
  let maxDiscount: number | null = null;
  let buyQty: number | null = null;
  let getQty: number | null = null;
  let rewardDishId: string | null = null;
  if (kind === "bill_discount" || kind === "dish_discount") {
    valueType = percentMode ? "percent" : "amount";
    value = percentMode ? required(whole(formData, "percent", "Persen"), "Isi persen potongan.") : required(rupiah(formData, "amount", "Potongan"), "Isi besar potongan.");
    maxDiscount = percentMode ? rupiah(formData, "maxDiscount", "Maksimal potongan") : null;
  } else if (kind === "special_price") {
    valueType = "fixed_price";
    value = required(rupiah(formData, "fixedPrice", "Harga promo"), "Isi harga promo.");
  } else if (kind === "buy_x_get_y") {
    valueType = "percent";
    value = required(whole(formData, "rewardPercent", "Diskon dish yang didapat"), "Isi diskon dish yang didapat (100 untuk gratis).");
    maxDiscount = rupiah(formData, "maxDiscount", "Maksimal potongan");
    buyQty = required(whole(formData, "buyQty", "Jumlah beli"), "Isi jumlah beli.");
    getQty = required(whole(formData, "getQty", "Jumlah dapat"), "Isi jumlah dapat.");
    rewardDishId = field(formData, "rewardDishId") || null;
  } else {
    valueType = "free_item";
    value = required(whole(formData, "freeQty", "Jumlah gratis"), "Isi jumlah dish gratis.");
    rewardDishId = field(formData, "freeDishId") || null;
  }
  const usesTargets = kind === "dish_discount" || kind === "special_price" || kind === "buy_x_get_y";
  const days = list(formData, "days").map(Number);

  return {
    name: field(formData, "name"),
    kind,
    valueType,
    value,
    maxDiscount,
    minSpend: rupiah(formData, "minSpend", "Minimal belanja") ?? 0,
    channels: list(formData, "channels"),
    storeIds: field(formData, "storeScope") === "some" ? list(formData, "stores") : null,
    startsOn: field(formData, "startsOn") || null,
    endsOn: field(formData, "endsOn") || null,
    daysOfWeek: days,
    timeStart: field(formData, "timeStart") || null,
    timeEnd: field(formData, "timeEnd") || null,
    memberOnly: formData.get("memberOnly") === "on",
    usageLimit: whole(formData, "usageLimit", "Kuota"),
    perCustomerLimit: whole(formData, "perCustomerLimit", "Batas per tamu"),
    buyQty,
    getQty,
    rewardDishId,
    targetDishIds: usesTargets ? list(formData, "dishes") : [],
    targetCategoryIds: usesTargets ? list(formData, "categories") : [],
    isActive: formData.get("isActive") === "on",
  };
}

export async function createPromotionAction(slug: string, _prev: ActionState, formData: FormData): Promise<ActionState> {
  const result = await run("promotion_created", slug, (actor) => createPromotion(getDb(), actor, readPromotion(formData)));
  if ("error" in result) return { error: result.error };
  redirect(`/admin/m/${slug}/promotions?dibuat=1`);
}

export async function updatePromotionAction(slug: string, id: string, _prev: ActionState, formData: FormData): Promise<ActionState> {
  const result = await run("promotion_updated", slug, (actor) => updatePromotion(getDb(), actor, id, readPromotion(formData)));
  return "error" in result ? { error: result.error } : { saved: Date.now() };
}

export async function setPromotionActiveAction(slug: string, _prev: ActionState, formData: FormData): Promise<ActionState> {
  const result = await run("promotion_active_changed", slug, (actor) =>
    setPromotionActive(getDb(), actor, field(formData, "promotionId"), field(formData, "isActive") === "true"),
  );
  return "error" in result ? { error: result.error } : { saved: Date.now() };
}
