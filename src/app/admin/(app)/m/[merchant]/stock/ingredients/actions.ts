"use server";

import { revalidatePath } from "next/cache";
import type { ActionState } from "@/components/admin/action-state";
import { formatQuantity, isIngredientUnit, parseQuantity, type IngredientUnit } from "@/lib/costing/quantity";
import { formatIdr } from "@/lib/ordering/cart";
import type { StudioAction } from "@/lib/telemetry/events";
import { hasPermission } from "@/server/auth/policy";
import { requireMerchant, type MerchantContext } from "@/server/auth/session";
import {
  RECIPE_MAX_LINES,
  archiveIngredient,
  createIngredient,
  recordIngredientStock,
  saveDishRecipe,
  setStorePrice,
  updateIngredient,
  type IngredientInput,
} from "@/server/costing/ingredients";
import { getDb } from "@/server/db/client";
import { MenuError, type Actor } from "@/server/menu/service";
import { STOCK_OUT_REASONS, type StockAction, type StockOutReason } from "@/server/menu/stock";
import { isUuid, parseRupiah } from "@/server/menu/validation";
import { trackStaffAction, trackStaffActionDenied, trackStaffActionRejected } from "@/server/telemetry/staff";

class InputError extends Error {}

const field = (formData: FormData, name: string) => String(formData.get(name) ?? "");

function id(value: string): string {
  if (!isUuid(value)) throw new InputError("Data tidak ditemukan. Muat ulang halaman.");
  return value;
}

function quantity(input: string, label: string, options: { allowZero?: boolean } = {}): number {
  const parsed = parseQuantity(input, label, options);
  if (!parsed.ok) throw new InputError(parsed.error);
  return parsed.value;
}

function rupiah(input: string, label: string): number {
  const parsed = parseRupiah(input);
  if (!parsed.ok) throw new InputError(`${label}: ${parsed.error}`);
  return parsed.value;
}

async function run(
  action: StudioAction,
  slug: string,
  permission: "stock.manage" | "menu.write",
  denied: string,
  change: (context: MerchantContext & { actor: Actor }) => Promise<void | string>,
): Promise<ActionState> {
  const context = await requireMerchant(slug);
  if (!hasPermission(context.access, permission)) {
    trackStaffActionDenied(action, context);
    return { error: denied };
  }
  const actor = { merchantId: context.access.merchantId, membershipId: context.access.membershipId };
  let notice: string | undefined;
  try {
    notice = (await change({ ...context, actor })) || undefined;
  } catch (error) {
    if (error instanceof InputError || error instanceof MenuError) {
      trackStaffActionRejected(action, context, error instanceof MenuError ? "rule" : "input");
      return { error: error.message };
    }
    throw error;
  }
  trackStaffAction("studio", action, context);
  revalidatePath(`/admin/m/${slug}/stock/ingredients`);
  revalidatePath(`/admin/m/${slug}/menu`, "layout");
  return notice ? { saved: Date.now(), notice } : { saved: Date.now() };
}

const NO_STOCK = "Akun Anda tidak punya izin mengatur bahan dan stok.";

function ingredientInput(formData: FormData): IngredientInput {
  const unit = field(formData, "unit");
  if (!isIngredientUnit(unit)) throw new InputError("Pilih satuan: gram, mililiter atau buah.");
  const low = field(formData, "lowStock").trim();
  return {
    name: field(formData, "name"),
    unit: unit as IngredientUnit,
    packCost: rupiah(field(formData, "packCost"), "Harga beli"),
    packQtyMilli: quantity(field(formData, "packQty"), "Isi per kemasan"),
    lowStockMilli: low === "" ? null : quantity(low, "Batas menipis", { allowZero: true }),
  };
}

export async function createIngredientAction(slug: string, _prev: ActionState, formData: FormData) {
  return run("ingredient_saved", slug, "stock.manage", NO_STOCK, async ({ actor }) => {
    await createIngredient(getDb(), actor, ingredientInput(formData));
  });
}

export async function updateIngredientAction(slug: string, ingredientId: string, _prev: ActionState, formData: FormData) {
  return run("ingredient_saved", slug, "stock.manage", NO_STOCK, async ({ actor }) => {
    await updateIngredient(getDb(), actor, id(ingredientId), ingredientInput(formData));
  });
}

export async function archiveIngredientAction(slug: string, ingredientId: string) {
  return run("ingredient_archived", slug, "stock.manage", NO_STOCK, async ({ actor }) => {
    await archiveIngredient(getDb(), actor, id(ingredientId));
  });
}

const ACTIONS: readonly StockAction[] = ["in", "out", "count"];

export async function recordIngredientStockAction(slug: string, _prev: ActionState, formData: FormData) {
  return run("ingredient_stock_recorded", slug, "stock.manage", NO_STOCK, async ({ actor }) => {
    const action = field(formData, "action") as StockAction;
    if (!ACTIONS.includes(action)) throw new InputError("Pilih stok masuk, keluar, atau hitung ulang.");
    const reason = field(formData, "outReason");
    const total = field(formData, "totalCost").trim();
    const qtyMilli = quantity(field(formData, "qty"), action === "count" ? "Jumlah sekarang" : "Jumlah", { allowZero: action === "count" });
    const totalCost = action === "in" && total !== "" ? rupiah(total, "Total harga") : null;
    await recordIngredientStock(getDb(), actor, {
      storeId: id(field(formData, "storeId")),
      ingredientId: id(field(formData, "ingredientId")),
      action,
      qtyMilli,
      // Own keys only: "toString" or "constructor" is not a reason.
      outReason: action === "out" ? (Object.hasOwn(STOCK_OUT_REASONS, reason) ? (reason as StockOutReason) : "other") : undefined,
      note: field(formData, "note").slice(0, 200),
      totalCost,
      confirmPrice: field(formData, "confirmPrice") === "yes",
    });
    // Says the new branch price in the same second, so a typo is seen at once.
    const unit = field(formData, "unit");
    if (totalCost !== null && isIngredientUnit(unit)) {
      return `Tersimpan. Harga beli cabang ini sekarang ${formatIdr(totalCost)} per ${formatQuantity(qtyMilli, unit)}.`;
    }
  });
}

/** Corrects a branch's purchase price, or ("clear") goes back to the merchant's price. */
export async function setStorePriceAction(slug: string, storeId: string, ingredientId: string, _prev: ActionState, formData: FormData) {
  return run("ingredient_store_price_saved", slug, "stock.manage", NO_STOCK, async ({ actor }) => {
    if (field(formData, "mode") === "clear") {
      await setStorePrice(getDb(), actor, id(storeId), id(ingredientId), null);
      return "Tersimpan. Cabang ini memakai harga merchant lagi.";
    }
    const next = { packCost: rupiah(field(formData, "packCost"), "Harga beli cabang"), packQtyMilli: quantity(field(formData, "packQty"), "Isi per kemasan") };
    await setStorePrice(getDb(), actor, id(storeId), id(ingredientId), next, { confirmPrice: field(formData, "confirmPrice") === "yes" });
  });
}

/** The dish editor's recipe: rows of `ingredientId` and `qty` in order; a row with neither is skipped. */
export async function saveRecipeAction(slug: string, dishId: string, _prev: ActionState, formData: FormData) {
  return run("recipe_saved", slug, "menu.write", "Akun Anda tidak punya izin mengubah resep.", async ({ actor }) => {
    const ingredientIds = formData.getAll("ingredientId").map(String);
    const quantities = formData.getAll("qty").map(String);
    if (ingredientIds.length !== quantities.length || ingredientIds.length > RECIPE_MAX_LINES + 5) {
      throw new InputError("Resep tidak terbaca. Muat ulang halaman.");
    }
    const lines: { ingredientId: string; qtyMilli: number }[] = [];
    for (const [index, ingredientId] of ingredientIds.entries()) {
      const qty = quantities[index].trim();
      if (!ingredientId && !qty) continue;
      if (!ingredientId) throw new InputError(`Baris ${index + 1}: pilih bahannya.`);
      lines.push({ ingredientId: id(ingredientId), qtyMilli: quantity(qty, `Baris ${index + 1}: jumlah`) });
    }
    await saveDishRecipe(getDb(), actor, id(dishId), lines);
  });
}
