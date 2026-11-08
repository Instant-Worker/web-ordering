"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import type { ActionState } from "@/components/admin/action-state";
import { hasPermission } from "@/server/auth/policy";
import { requireMerchant, type MerchantContext } from "@/server/auth/session";
import { getDb } from "@/server/db/client";
import { undoLastDishChange } from "@/server/menu/history";
import { getMenuAssistant } from "@/server/ai/anthropic";
import { AI_LIMIT_MESSAGE, MenuAssistantError } from "@/server/ai/menu-assistant";
import { consumeRate } from "@/server/limits";
import { parseDescription, parseSuggestedGroups, type SuggestedGroup } from "@/server/menu/ai-suggestions";
import {
  MenuError,
  addGroupWithOptions,
  addOption,
  addDishesToCategory,
  getDishContext,
  createCategory,
  deleteCategory,
  deleteDish,
  deleteGroup,
  leaveSharedGroup,
  moveCategory,
  moveGroup,
  moveOption,
  removeOption,
  saveDishCounterSettings,
  renameCategory,
  updateDish,
  updateGroup,
  updateOption,
  type Actor,
  type DishInput,
  type DishKind,
  type OptionChild,
} from "@/server/menu/service";
import { parseArtKind } from "@/lib/menu/art-kind";
import { saveDishSynonyms } from "@/server/menu/synonyms";
import { saveDishStorePrices } from "@/server/menu/store-prices";
import { SELL_AT_STORE_PERMISSION, sellDishAtStore } from "@/server/menu/not-sold";
import { readStorePriceForm } from "@/lib/menu/store-price-form";
import { FREE_CONFIRM_FIELD, FREE_CONFIRM_MESSAGE, needsFreeConfirmation } from "@/lib/menu/free-price";
import {
  DESCRIPTION_MAX_LENGTH,
  isUuid,
  parseCode,
  parseMaxQty,
  parseCounterColor,
  parseName,
  parseOpenPriceRange,
  readEnglishField,
  parseOptionalText,
  parseRupiah,
  parseSelectionRange,
  type Parsed,
} from "@/server/menu/validation";
import { PHOTO_MAX_BYTES, PhotoError, processDishPhoto } from "@/server/menu/photo";
import { copyGroupsToDish, hideDish, quickAddDish } from "@/server/menu/quick-add";
import { parseGroupSeen } from "@/lib/menu/group-edit";
import { deleteAllDishPhotos, deleteDishPhoto, setPrimaryDishPhoto, uploadDishPhoto } from "@/server/menu/photos";
import { StorageError, getObjectStorage } from "@/server/storage/object-storage";
import { aiAssistEnabled, trackAiUse, trackStaffAction, trackStaffActionDenied, trackStaffActionRejected } from "@/server/telemetry/staff";
import type { StudioAction } from "@/lib/telemetry/events";

const field = (formData: FormData, name: string) => String(formData.get(name) ?? "");
/** An id from a hidden field. A tampered or stale value reads as "not found", never as a database error. */
function id(formData: FormData, name: string): string {
  const value = field(formData, name);
  if (!isUuid(value)) throw new InputError("Data tidak ditemukan. Muat ulang halaman.");
  return value;
}
const direction = (formData: FormData) => (field(formData, "direction") === "up" ? "up" : "down");

class InputError extends Error {}

function take<T>(parsed: Parsed<T>): T {
  if (!parsed.ok) throw new InputError(parsed.error);
  return parsed.value;
}

/** An optional English field; keep and clear rules are in `readEnglishField`. */
function english(formData: FormData, name: string, label: string, max?: number): string | null | undefined {
  return take(readEnglishField(formData, name, label, max));
}

/**
 * Runs one menu change for the merchant in the URL: checks the permission, maps input and
 * menu errors to a message on the form, and refreshes the menu pages.
 */
async function run(
  action: StudioAction,
  slug: string,
  permission: string,
  change: (context: MerchantContext & { actor: Actor }) => Promise<string | void>,
): Promise<ActionState> {
  const context = await requireMerchant(slug);
  if (!hasPermission(context.access, permission)) {
    trackStaffActionDenied(action, context);
    return { error: "Akun Anda tidak punya izin untuk perubahan ini." };
  }
  const actor = { merchantId: context.access.merchantId, membershipId: context.access.membershipId };
  let destination: string | void;
  try {
    destination = await change({ ...context, actor });
  } catch (error) {
    if (error instanceof InputError || error instanceof MenuError || error instanceof PhotoError) {
      trackStaffActionRejected(action, context, error instanceof MenuError ? "rule" : "input");
      return { error: error.message };
    }
    if (error instanceof StorageError) {
      trackStaffActionRejected(action, context, "storage");
      return { error: "Penyimpanan foto sedang bermasalah. Coba lagi sebentar lagi." };
    }
    throw error;
  }
  trackStaffAction("studio", action, context);
  revalidatePath(`/admin/m/${slug}/menu`, "layout");
  if (destination) redirect(destination);
  return { saved: Date.now() };
}

function readDishInput(formData: FormData): { input: DishInput; categoryIds: string[] } {
  const kind: DishKind = field(formData, "kind") === "modifier" ? "modifier" : "item";
  return {
    input: {
      name: take(parseName(field(formData, "name"), "Nama item")),
      description: take(parseOptionalText(field(formData, "description"), DESCRIPTION_MAX_LENGTH, "Deskripsi")),
      nameEn: english(formData, "nameEn", "Nama (English)"),
      descriptionEn: english(formData, "descriptionEn", "Deskripsi (English)", DESCRIPTION_MAX_LENGTH),
      kind,
      basePrice: take(parseRupiah(field(formData, "basePrice"))),
      sku: take(parseCode(field(formData, "sku"), "SKU")),
      plu: take(parseCode(field(formData, "plu"), "PLU")),
      isActive: formData.get("isActive") === "on",
    },
    categoryIds: formData
      .getAll("categoryIds")
      .map(String)
      .map((value) => {
        if (!isUuid(value)) throw new InputError("Kategori tidak ditemukan.");
        return value;
      }),
  };
}

// ---------------------------------------------------------------- categories

export async function createCategoryAction(slug: string, _prev: ActionState, formData: FormData) {
  return run("category_created", slug, "menu.write", async ({ actor }) => {
    await createCategory(getDb(), actor, take(parseName(field(formData, "name"), "Nama kategori")));
  });
}

export async function renameCategoryAction(slug: string, _prev: ActionState, formData: FormData) {
  return run("category_renamed", slug, "menu.write", async ({ actor }) => {
    const name = take(parseName(field(formData, "name"), "Nama kategori"));
    const nameEn = english(formData, "nameEn", "Nama kategori (English)");
    // A form without the field keeps the saved kind; one with it sends one of the listed kinds or is refused.
    const artKind = formData.has("artKind") ? take(parseArtKind(field(formData, "artKind"))) : undefined;
    await renameCategory(getDb(), actor, id(formData, "categoryId"), name, nameEn, artKind);
  });
}

export async function deleteCategoryAction(slug: string, _prev: ActionState, formData: FormData) {
  return run("category_deleted", slug, "menu.write", ({ actor }) => deleteCategory(getDb(), actor, id(formData, "categoryId")));
}

export async function addDishesToCategoryAction(slug: string, _prev: ActionState, formData: FormData) {
  return run("category_dishes_added", slug, "menu.write", ({ actor }) =>
    addDishesToCategory(getDb(), actor, id(formData, "categoryId"), formData.getAll("dishIds").map((value) => {
      if (!isUuid(String(value))) throw new InputError("Menu tidak ditemukan. Muat ulang halaman.");
      return String(value);
    })),
  );
}

export async function moveCategoryAction(slug: string, _prev: ActionState, formData: FormData) {
  return run("category_moved", slug, "menu.write", ({ actor }) =>
    moveCategory(getDb(), actor, id(formData, "categoryId"), direction(formData)),
  );
}

// ---------------------------------------------------------------- dishes

/**
 * Quick add from a phone: photo, name, price, categories and copied customization groups in one save.
 * It comes back to the saved card: "Tambah item lagi", "Lengkapi di editor" or "Batalkan, sembunyikan lagi".
 */
export async function quickAddDishAction(slug: string, _prev: ActionState, formData: FormData) {
  return run("dish_quick_added", slug, "menu.write", async ({ actor, access }) => {
    const name = take(parseName(field(formData, "name"), "Nama menu"));
    // An empty price is refused, not read as Rp0 (product decision, 17 Oct 2026).
    const basePrice = take(parseRupiah(field(formData, "basePrice")));
    if (needsFreeConfirmation({ price: basePrice, canPrice: hasPermission(access, "menu.price"), confirmed: formData.get(FREE_CONFIRM_FIELD) === "on" })) {
      throw new InputError(FREE_CONFIRM_MESSAGE);
    }
    if (basePrice !== 0 && !hasPermission(access, "menu.price")) {
      throw new InputError("Akun Anda tidak punya izin mengisi harga. Kosongkan harga atau minta pemilik mengisinya.");
    }
    const newCategory = formData.getAll("categoryIds").includes("new") ? field(formData, "newCategory").trim() : "";
    // "new" is the "+ Kategori baru" choice; its name comes in newCategory.
    const categoryIds = formData.getAll("categoryIds").filter((value) => value !== "new").map((value) => {
      if (!isUuid(String(value))) throw new InputError("Kategori tidak ditemukan.");
      return String(value);
    });
    // A menu in no category never reaches guests, so quick add does not save one.
    if (categoryIds.length === 0 && !newCategory) throw new InputError("Pilih kategori atau buat kategori baru supaya item ini tampil ke tamu.");
    // The camera and the gallery are two inputs; the page empties one when the other is used.
    const file = formData.getAll("photo").find((value): value is File => value instanceof File && value.size > 0);
    // Refused before it is read, with a sentence; the body limit is above this so it gets here (#263).
    if (file && file.size > PHOTO_MAX_BYTES) throw new InputError("Foto terlalu besar. Maksimal 10 MB, atau ambil ulang dengan kamera.");
    const tidy = formData.get("tidy") === "on";
    const storage = file ? photoStorage() : null;
    const photo = file ? await processDishPhoto(new Uint8Array(await file.arrayBuffer()), { tidy }) : null;
    const dishId = await quickAddDish(getDb(), storage, actor, {
      name,
      basePrice,
      categoryIds,
      newCategoryName: newCategory ? take(parseName(newCategory, "Kategori baru")) : null,
      groupIds: formData.getAll("groupIds").map((value) => {
        if (!isUuid(String(value))) throw new InputError("Grup pilihan tidak ditemukan. Muat ulang halaman.");
        return String(value);
      }),
      canChangePrice: hasPermission(access, "menu.price"),
      photo,
      tidy,
      // The branch the item shows at; the others get it switched off (R-STU-4-04).
      storeId: isUuid(field(formData, "storeId")) ? field(formData, "storeId") : null,
      requestId: isUuid(field(formData, "requestId")) ? field(formData, "requestId") : undefined,
    });
    return `/admin/m/${slug}/menu/new?added=${dishId}`;
  });
}

export async function copyGroupsAction(slug: string, dishId: string, _prev: ActionState, formData: FormData) {
  return run("customization_groups_reused", slug, "menu.write", async ({ actor, access }) => {
    if (!isUuid(dishId)) throw new InputError("Menu tidak ditemukan.");
    const groupIds = formData.getAll("groupIds").map((value) => {
      if (!isUuid(String(value))) throw new InputError("Grup pilihan tidak ditemukan. Muat ulang halaman.");
      return String(value);
    });
    await copyGroupsToDish(getDb(), actor, dishId, groupIds, { canChangePrice: hasPermission(access, "menu.price") });
  });
}

/** "Batalkan, sembunyikan lagi" on the card after a quick add. */
export async function hideQuickAddedAction(slug: string, dishId: string) {
  return run("dish_quick_add_undone", slug, "menu.write", async ({ actor }) => {
    if (!isUuid(dishId)) throw new InputError("Menu tidak ditemukan.");
    await hideDish(getDb(), actor, dishId);
  });
}

export async function updateDishAction(slug: string, dishId: string, _prev: ActionState, formData: FormData) {
  return run("dish_updated", slug, "menu.write", async ({ actor, access }) => {
    if (!isUuid(dishId)) throw new InputError("Item menu tidak ditemukan.");
    const { input, categoryIds } = readDishInput(formData);
    await updateDish(getDb(), actor, dishId, input, categoryIds, {
      canChangePrice: hasPermission(access, "menu.price"),
      // "Gratis?" as in quick add: an item whose price becomes Rp0 needs the tick.
      freeConfirmed: formData.get(FREE_CONFIRM_FIELD) === "on",
    });
  });
}

export async function undoDishChangeAction(slug: string, dishId: string, changeId: string) {
  return run("dish_change_undone", slug, "menu.write", async ({ actor, access }) => {
    if (!isUuid(dishId) || !/^\d{1,19}$/.test(changeId)) throw new InputError("Perubahan tidak ditemukan.");
    await undoLastDishChange(getDb(), actor, dishId, changeId, { canChangePrice: hasPermission(access, "menu.price") });
  });
}

export async function saveDishCounterSettingsAction(slug: string, dishId: string, _prev: ActionState, formData: FormData) {
  return run("dish_counter_settings_saved", slug, "menu.write", async ({ actor, access }) => {
    if (!isUuid(dishId)) throw new InputError("Item menu tidak ditemukan.");
    const openPrice =
      formData.get("isOpenPrice") === "on" ? take(parseOpenPriceRange(field(formData, "openPriceMin"), field(formData, "openPriceMax"))) : null;
    const counterColor = take(parseCounterColor(field(formData, "counterColor")));
    await saveDishCounterSettings(getDb(), actor, dishId, { openPrice, counterColor }, {
      canChangePrice: hasPermission(access, "menu.price"),
    });
  });
}

export async function saveDishSynonymsAction(slug: string, dishId: string, _prev: ActionState, formData: FormData) {
  return run("dish_synonyms_saved", slug, "menu.write", async ({ actor }) => {
    if (!isUuid(dishId)) throw new InputError("Item menu tidak ditemukan.");
    await saveDishSynonyms(getDb(), actor, dishId, field(formData, "synonyms"));
  });
}

export async function deleteDishAction(slug: string, dishId: string) {
  return run("dish_deleted", slug, "menu.write", async ({ actor }) => {
    if (!isUuid(dishId)) throw new InputError("Item menu tidak ditemukan.");
    await deleteDish(getDb(), actor, dishId);
    const storage = getObjectStorage();
    if (storage) await deleteAllDishPhotos(getDb(), storage, actor, dishId);
    return `/admin/m/${slug}/menu`;
  });
}

// ---------------------------------------------------------------- customization groups

function readGroupInput(formData: FormData) {
  const range = take(parseSelectionRange(field(formData, "minSelect"), field(formData, "maxSelect")));
  return {
    name: take(parseName(field(formData, "name"), "Nama grup")),
    nameEn: english(formData, "nameEn", "Nama grup (English)"),
    minSelect: range.min,
    maxSelect: range.max,
  };
}

/** The rows of the new-group form that have a name, each with its extra price (empty = free). */
function readOptionRows(formData: FormData) {
  const names = formData.getAll("optionName").map(String);
  const prices = formData.getAll("optionPrice").map(String);
  const rows = names.flatMap((name, index) => {
    if (!name.trim()) return [];
    const price = prices[index] ?? "";
    return [{
      name: take(parseName(name, "Nama pilihan")),
      priceDelta: price.trim() === "" ? 0 : take(parseRupiah(price, { allowNegative: true })),
    }];
  });
  const seen = new Set<string>();
  for (const row of rows) {
    const key = row.name.toLowerCase();
    if (seen.has(key)) throw new InputError(`Pilihan ${row.name} ditulis dua kali.`);
    seen.add(key);
  }
  return rows;
}

export async function createGroupAction(slug: string, dishId: string, _prev: ActionState, formData: FormData) {
  return run("customization_group_created", slug, "menu.write", async ({ actor, access }) => {
    if (!isUuid(dishId)) throw new InputError("Item menu tidak ditemukan.");
    const group = readGroupInput(formData);
    const options = readOptionRows(formData);
    if (options.some((o) => o.priceDelta !== 0) && !hasPermission(access, "menu.price")) {
      throw new InputError("Akun Anda tidak punya izin mengisi harga. Kosongkan tambahan harga.");
    }
    // The service refuses a required group without enough options, including none at all.
    await addGroupWithOptions(getDb(), actor, dishId, { ...group, options }, "studio");
  });
}

export async function updateGroupAction(slug: string, _prev: ActionState, formData: FormData) {
  return run("customization_group_updated", slug, "menu.write", ({ actor }) =>
    updateGroup(getDb(), actor, id(formData, "groupId"), readGroupInput(formData), parseGroupSeen(formData.get("seen"))),
  );
}

export async function deleteGroupAction(slug: string, _prev: ActionState, formData: FormData) {
  return run("customization_group_deleted", slug, "menu.write", ({ actor }) => deleteGroup(getDb(), actor, id(formData, "groupId")));
}

export async function leaveSharedGroupAction(slug: string, _prev: ActionState, formData: FormData) {
  return run("customization_group_unshared", slug, "menu.write", ({ actor }) => leaveSharedGroup(getDb(), actor, id(formData, "groupId")));
}

export async function moveGroupAction(slug: string, _prev: ActionState, formData: FormData) {
  return run("customization_group_moved", slug, "menu.write", ({ actor }) =>
    moveGroup(getDb(), actor, id(formData, "groupId"), direction(formData)),
  );
}

// ---------------------------------------------------------------- customization options

function readOptionInput(formData: FormData) {
  const priceText = field(formData, "priceDelta");
  return {
    priceDelta: priceText.trim() === "" ? 0 : take(parseRupiah(priceText, { allowNegative: true })),
    isDefault: formData.get("isDefault") === "on",
    maxQty: take(parseMaxQty(field(formData, "maxQty"))),
    childNameEn: english(formData, "childNameEn", "Nama pilihan (English)"),
  };
}

export async function addOptionAction(slug: string, _prev: ActionState, formData: FormData) {
  return run("customization_option_added", slug, "menu.write", async ({ actor, access }) => {
    const input = readOptionInput(formData);
    if (input.priceDelta !== 0 && !hasPermission(access, "menu.price")) {
      throw new InputError("Akun Anda tidak punya izin mengisi harga. Kosongkan tambahan harga.");
    }
    const existingDishId = field(formData, "childDishId");
    if (existingDishId && !isUuid(existingDishId)) throw new InputError("Item menu tidak ditemukan.");
    const newName = field(formData, "newName");
    let child: OptionChild;
    if (existingDishId && newName.trim()) {
      throw new InputError("Pilih item yang sudah ada atau tulis nama pilihan baru, jangan keduanya.");
    } else if (existingDishId) {
      if (field(formData, "newNameEn").trim()) {
        throw new InputError("Nama English di sini untuk pilihan baru. Untuk item yang sudah ada, isi nama English di halaman item itu.");
      }
      child = { existingDishId };
    } else if (newName.trim()) {
      child = {
        newModifier: {
          name: take(parseName(newName, "Nama pilihan")),
          nameEn: english(formData, "newNameEn", "Nama pilihan (English)"),
          basePrice: 0,
        },
      };
    } else {
      throw new InputError("Pilih item yang sudah ada atau tulis nama pilihan baru.");
    }
    await addOption(getDb(), actor, id(formData, "groupId"), child, input);
  });
}

export async function updateOptionAction(slug: string, _prev: ActionState, formData: FormData) {
  return run("customization_option_updated", slug, "menu.write", ({ actor, access }) =>
    updateOption(getDb(), actor, id(formData, "optionId"), readOptionInput(formData), {
      canChangePrice: hasPermission(access, "menu.price"),
    }),
  );
}

export async function removeOptionAction(slug: string, _prev: ActionState, formData: FormData) {
  return run("customization_option_removed", slug, "menu.write", ({ actor }) => removeOption(getDb(), actor, id(formData, "optionId")));
}

export async function moveOptionAction(slug: string, _prev: ActionState, formData: FormData) {
  return run("customization_option_moved", slug, "menu.write", ({ actor }) =>
    moveOption(getDb(), actor, id(formData, "optionId"), direction(formData)),
  );
}

// ---------------------------------------------------------------- AI helpers on the dish page

export interface AiDescriptionState {
  error?: string;
  description?: string;
  /** Changes on every draft so the form fills the textarea again for a repeated request. */
  at?: number;
}

export interface AiSuggestionState {
  error?: string;
  groups?: SuggestedGroup[];
}

async function aiContext(slug: string, dishId: string) {
  const context = await requireMerchant(slug);
  const { access } = context;
  if (!hasPermission(access, "menu.write")) throw new InputError("Akun Anda tidak punya izin mengubah menu.");
  if (!isUuid(dishId)) throw new InputError("Item menu tidak ditemukan.");
  const assistant = getMenuAssistant();
  if (!assistant || !(await aiAssistEnabled(context))) throw new InputError("AI belum aktif di server ini.");
  const dish = await getDishContext(getDb(), access.merchantId, dishId);
  if (!dish) throw new InputError("Item menu tidak ditemukan.");
  if (!(await consumeRate(getDb(), "ai_merchant", access.merchantId))) throw new InputError(AI_LIMIT_MESSAGE);
  return { assistant, dish, context };
}

export async function aiDescribeAction(slug: string, dishId: string): Promise<AiDescriptionState> {
  let ai: Awaited<ReturnType<typeof aiContext>> | null = null;
  try {
    ai = await aiContext(slug, dishId);
    const parsed = parseDescription(await ai.assistant.describeDish(ai.dish));
    trackAiUse(ai.context, "describe_dish", parsed.ok ? { ok: true } : { ok: false, reason: "unreadable" });
    return parsed.ok ? { description: parsed.value, at: Date.now() } : { error: parsed.error };
  } catch (error) {
    if (ai && error instanceof MenuAssistantError) trackAiUse(ai.context, "describe_dish", { ok: false, reason: "provider" });
    if (error instanceof InputError || error instanceof MenuAssistantError) return { error: error.message };
    throw error;
  }
}

export async function aiSuggestAction(slug: string, dishId: string): Promise<AiSuggestionState> {
  let ai: Awaited<ReturnType<typeof aiContext>> | null = null;
  try {
    ai = await aiContext(slug, dishId);
    const groups = parseSuggestedGroups(
      await ai.assistant.suggestCustomizations(ai.dish),
      ai.dish.existingGroups.map((g) => g.name),
    );
    trackAiUse(ai.context, "suggest_customizations", groups.length > 0 ? { ok: true } : { ok: false, reason: "empty" });
    return groups.length > 0 ? { groups } : { error: "AI tidak punya saran kustomisasi untuk item ini." };
  } catch (error) {
    if (ai && error instanceof MenuAssistantError) trackAiUse(ai.context, "suggest_customizations", { ok: false, reason: "provider" });
    if (error instanceof InputError || error instanceof MenuAssistantError) return { error: error.message };
    throw error;
  }
}

export async function addSuggestedGroupAction(slug: string, dishId: string, _prev: ActionState, formData: FormData) {
  return run("suggested_group_added", slug, "menu.write", async ({ actor }) => {
    if (!isUuid(dishId)) throw new InputError("Item menu tidak ditemukan.");
    const range = take(parseSelectionRange(field(formData, "minSelect"), field(formData, "maxSelect")));
    const options = formData.getAll("options").map((value) => take(parseName(String(value), "Nama pilihan")));
    if (options.length === 0) throw new InputError("Grup ini tidak punya pilihan.");
    const maxSelect = Math.min(range.max, options.length);
    await addGroupWithOptions(getDb(), actor, dishId, {
      name: take(parseName(field(formData, "name"), "Nama grup")),
      minSelect: Math.min(range.min, maxSelect),
      maxSelect,
      options: options.map((name) => ({ name, priceDelta: 0 })),
    });
  });
}

// ---------------------------------------------------------------- per-store prices and availability

/**
 * Each row arrives as `row=<storeId>:<channel>` with `price:<key>` (empty = base price) and
 * `available:<key>` (checkbox). Price and availability each need their own permission; the
 * service refuses changes the account may not make.
 */
export async function saveStorePricesAction(slug: string, dishId: string, _prev: ActionState, formData: FormData) {
  return run("store_prices_saved", slug, "menu.read", async ({ actor, access }) => {
    if (!isUuid(dishId)) throw new InputError("Item menu tidak ditemukan.");
    const canChangePrice = hasPermission(access, "menu.price");
    const canChangeAvailability = hasPermission(access, "menu.availability");
    if (!canChangePrice && !canChangeAvailability) {
      throw new InputError("Akun Anda tidak punya izin mengubah harga atau ketersediaan.");
    }
    // A store set "untuk semua cara pesan" sends one price and one "Tersedia" for all its channels (#188).
    const read = readStorePriceForm(formData);
    if (!read || read.some((row) => !isUuid(row.storeId))) throw new InputError("Data tidak ditemukan. Muat ulang halaman.");
    const rows = read.map(({ storeId, channel, priceText, isAvailable }) => ({
      storeId,
      channel,
      price: priceText.trim() === "" ? null : take(parseRupiah(priceText)),
      isAvailable,
    }));
    const freeConfirmed = read.filter((row) => row.freeConfirmed).map((row) => `${row.storeId}:${row.channel}`);
    await saveDishStorePrices(getDb(), actor, dishId, rows, { canChangePrice, canChangeAvailability, freeConfirmed });
  });
}

/** "Jual di cabang ini" (#421): a branch that did not sell the item sells it again. */
export async function sellAtStoreAction(slug: string, dishId: string, storeId: string) {
  return run("store_prices_saved", slug, SELL_AT_STORE_PERMISSION, async ({ actor }) => {
    if (!isUuid(dishId) || !isUuid(storeId)) throw new InputError("Data tidak ditemukan. Muat ulang halaman.");
    await sellDishAtStore(getDb(), actor, dishId, storeId);
  });
}

// ---------------------------------------------------------------- photos

function photoStorage() {
  const storage = getObjectStorage();
  if (!storage) throw new InputError("Upload foto belum diaktifkan di server ini.");
  return storage;
}

export async function uploadPhotoAction(slug: string, dishId: string, _prev: ActionState, formData: FormData) {
  return run("dish_photo_uploaded", slug, "menu.write", async ({ actor }) => {
    if (!isUuid(dishId)) throw new InputError("Item menu tidak ditemukan.");
    const file = formData.get("photo");
    if (!(file instanceof File) || file.size === 0) throw new InputError("Pilih foto dulu.");
    if (file.size > PHOTO_MAX_BYTES) throw new InputError("Foto terlalu besar. Maksimal 10 MB.");
    const bytes = new Uint8Array(await file.arrayBuffer());
    await uploadDishPhoto(getDb(), photoStorage(), actor, dishId, bytes, { tidy: formData.get("tidy") === "on" });
  });
}

export async function setPrimaryPhotoAction(slug: string, _prev: ActionState, formData: FormData) {
  return run("dish_photo_made_primary", slug, "menu.write", ({ actor }) => setPrimaryDishPhoto(getDb(), actor, id(formData, "photoId")));
}

export async function deletePhotoAction(slug: string, _prev: ActionState, formData: FormData) {
  return run("dish_photo_deleted", slug, "menu.write", ({ actor }) => deleteDishPhoto(getDb(), photoStorage(), actor, id(formData, "photoId")));
}
