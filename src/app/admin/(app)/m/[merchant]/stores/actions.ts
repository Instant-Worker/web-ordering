"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import type { ActionState } from "@/components/admin/action-state";
import { hasPermission } from "@/server/auth/policy";
import { requireMerchant } from "@/server/auth/session";
import { getDb } from "@/server/db/client";
import type { Actor } from "@/server/menu/service";
import { isUuid } from "@/server/menu/validation";
import { MenuPushError, enqueueMenuPush } from "@/server/pos/menu-jobs";
import { FIELD_BY_KEY, STORE_FIELDS, SETTING_FIELDS, parseSetting, type SettingKey, type SettingValue } from "@/server/settings/fields";
import { StoreAccessError } from "@/server/stores/access";
import { createBranch, parseBranchInput } from "@/server/stores/create-branch";
import { StoreCopyError, copyStoreConfig, parseCopyGroups, previewStoreCopy, type Can, type CopyPreview, type CopyRequest } from "@/server/stores/duplicate";
import {
  OWN_CHANNELS,
  StoreConfigError,
  addStoreClosure,
  parseStoreInput,
  removeStoreClosure,
  saveMerchantSettings,
  saveStoreChannel,
  saveStoreHours,
  saveStoreSettings,
  setStorePause,
  updateStore,
  type DineInMode,
  type OwnChannel,
  type PaymentTiming,
} from "@/server/stores/config";
import { localClock, type HoursRange } from "@/server/stores/hours";
import { deleteFormTemplate, deleteOrderMode, saveFormTemplate, saveOrderMode } from "@/server/stores/forms";
import { parsePreorderForm } from "@/server/order/preorder";
import { StoreError, parseTableInput, updateTable } from "@/server/stores/tables";
import { trackStaffAction, trackStaffActionDenied, trackStaffActionRejected } from "@/server/telemetry/staff";
import type { StudioAction } from "@/lib/telemetry/events";

const field = (formData: FormData, name: string) => String(formData.get(name) ?? "");

class InputError extends Error {
  /** The form field the message is about, so the form shows it there. */
  constructor(
    message: string,
    readonly field?: string,
  ) {
    super(message);
  }
}

function storeId(formData: FormData): string {
  const value = field(formData, "storeId");
  if (!isUuid(value)) throw new InputError("Toko tidak ditemukan. Muat ulang halaman.");
  return value;
}

/** An id picked from a list on the form; empty means none. */
function optionalId(formData: FormData, name: string, message: string): string | null {
  const value = field(formData, name);
  if (!value) return null;
  if (!isUuid(value)) throw new InputError(message);
  return value;
}

/**
 * Runs one store or settings change for the merchant in the URL: checks the permission, turns
 * validation and access errors into a message on the form, and refreshes the Studio pages.
 */
async function run(
  action: StudioAction,
  slug: string,
  permission: string,
  change: (actor: Actor, can: Can) => Promise<string | void>,
): Promise<ActionState> {
  const context = await requireMerchant(slug);
  const { access } = context;
  if (!hasPermission(access, permission)) {
    trackStaffActionDenied(action, context);
    return { error: "Akun Anda tidak punya izin untuk perubahan ini." };
  }
  const actor = { merchantId: access.merchantId, membershipId: access.membershipId };
  let destination: string | void;
  try {
    destination = await change(actor, (code) => hasPermission(access, code));
  } catch (error) {
    if (error instanceof InputError || error instanceof StoreConfigError || error instanceof StoreError || error instanceof MenuPushError || error instanceof StoreCopyError) {
      trackStaffActionRejected(action, context, error instanceof InputError ? "input" : "rule");
      return error instanceof InputError && error.field ? { error: error.message, field: error.field } : { error: error.message };
    }
    if (error instanceof StoreAccessError) {
      trackStaffActionRejected(action, context, "input");
      return { error: "Toko tidak ditemukan." };
    }
    throw error;
  }
  trackStaffAction("studio", action, context);
  revalidatePath(`/admin/m/${slug}`, "layout");
  if (destination) redirect(destination);
  return { saved: Date.now() };
}

function readStore(formData: FormData) {
  return parseStoreInput({
    code: field(formData, "code"),
    name: field(formData, "name"),
    address: field(formData, "address"),
    phone: field(formData, "phone"),
    timezone: field(formData, "timezone"),
    isActive: formData.get("isActive") === "on",
  });
}

// ---------------------------------------------------------------- stores

/** "Cabang baru" in one screen (ADR-059): opens the new store's Meja & QR tab when it has tables. */
export async function createBranchAction(slug: string, _prev: ActionState, formData: FormData) {
  return run("store_created", slug, "store.write", async (actor, can) => {
    const { access } = await requireMerchant(slug);
    const input = parseBranchInput({
      name: field(formData, "name"),
      address: field(formData, "address"),
      source: field(formData, "source"),
      tables: field(formData, "tables"),
      creationKey: field(formData, "creationKey"),
      dineIn: formData.get("dineIn") === "on",
      takeaway: formData.get("takeaway") === "on",
    });
    const { storeId, created, copied, skipped } = await createBranch(getDb(), actor, can, access.merchantName, input);
    // A copy opens the store's page, which says what came from the source and what did not (review of
    // #202); otherwise new tables open on Meja & QR, ready to print.
    if (created && input.sourceStoreId) {
      const query = new URLSearchParams({ ikut: copied.join(",") || "-", ...(skipped.length ? { lewat: skipped.join(",") } : {}) });
      return `/admin/m/${slug}/stores/${storeId}?${query.toString()}`;
    }
    return `/admin/m/${slug}/stores/${storeId}${input.tableCount > 0 ? "/meja" : ""}`;
  });
}

export async function updateStoreAction(slug: string, _prev: ActionState, formData: FormData) {
  return run("store_updated", slug, "store.write", (actor) => updateStore(getDb(), actor, storeId(formData), readStore(formData)));
}

// ---------------------------------------------------------------- channels

/** The pre-order fields, each checked against its own range; a refusal is shown on its field. */
function readPreorder(formData: FormData) {
  const parsed = parsePreorderForm((name) => (formData.get(name) === null ? null : field(formData, name)));
  // The slot radios have no field message of their own; a bad slot shows at the top of the form.
  if (!parsed.ok) throw new InputError(parsed.message, parsed.field === "preorderSlot" ? undefined : parsed.field);
  return parsed.settings;
}

export async function saveChannelAction(slug: string, _prev: ActionState, formData: FormData) {
  return run("channel_saved", slug, "store.write", async (actor, can) => {
    const channel = field(formData, "channel") as OwnChannel;
    if (!OWN_CHANNELS.includes(channel)) throw new InputError("Channel tidak dikenal.");
    const minText = field(formData, "minOrderAmount").replace(/[.\s]/g, "") || "0";
    if (!/^\d{1,12}$/.test(minText)) throw new InputError("Minimal pesanan diisi angka rupiah tanpa koma.");
    await saveStoreChannel(getDb(), actor, storeId(formData), {
      channel,
      isEnabled: formData.get("isEnabled") === "on",
      paymentTiming: field(formData, "paymentTiming") as PaymentTiming,
      dineInMode: channel === "dine_in" ? (field(formData, "dineInMode") as DineInMode) : null,
      minOrderAmount: Number(minText),
      callWaiter: channel === "dine_in" && formData.get("callWaiter") === "on",
      requestBill: channel === "dine_in" && formData.get("requestBill") === "on",
      formTemplateId: optionalId(formData, "formTemplateId", "Form tidak ditemukan. Muat ulang halaman."),
      preorder: channel === "takeaway" ? readPreorder(formData) : null,
    }, { mayConfigurePayments: can("payment.config") });
  });
}

// ---------------------------------------------------------------- hours, closures and pause

/** Reads `ranges` as JSON from the hours editor. */
function readRanges(formData: FormData): HoursRange[] {
  let parsed: unknown;
  try {
    parsed = JSON.parse(field(formData, "ranges") || "[]");
  } catch {
    throw new InputError("Jam buka tidak terbaca. Muat ulang halaman.");
  }
  if (!Array.isArray(parsed) || parsed.length > 28) throw new InputError("Jam buka tidak terbaca. Muat ulang halaman.");
  return parsed.map((item) => {
    const range = item as Record<string, unknown>;
    if (typeof range.day !== "number" || typeof range.open !== "string" || typeof range.close !== "string") {
      throw new InputError("Jam buka tidak terbaca. Muat ulang halaman.");
    }
    return { day: range.day, open: range.open, close: range.close };
  });
}

export async function saveHoursAction(slug: string, _prev: ActionState, formData: FormData) {
  return run("hours_saved", slug, "store.write", (actor) => saveStoreHours(getDb(), actor, storeId(formData), readRanges(formData)));
}

export async function addClosureAction(slug: string, _prev: ActionState, formData: FormData) {
  return run("closure_added", slug, "store.write", async (actor) => {
    const timezone = field(formData, "timezone") || "Asia/Jakarta";
    const reason = field(formData, "reason").trim().replace(/\s+/g, " ");
    let today: string;
    try {
      today = localClock(new Date(), timezone).date;
    } catch {
      today = localClock(new Date(), "Asia/Jakarta").date;
    }
    await addStoreClosure(getDb(), actor, storeId(formData), field(formData, "date"), reason || null, field(formData, "message"), today);
  });
}

export async function removeClosureAction(slug: string, _prev: ActionState, formData: FormData) {
  return run("closure_removed", slug, "store.write", (actor) => removeStoreClosure(getDb(), actor, storeId(formData), field(formData, "date")));
}

const PAUSE_MINUTES = new Set(["30", "60", "120", "240"]);

export async function pauseAction(slug: string, _prev: ActionState, formData: FormData) {
  return run("store_paused", slug, "store.write", async (actor) => {
    const choice = field(formData, "pause");
    const message = field(formData, "message");
    if (choice === "resume") return setStorePause(getDb(), actor, storeId(formData), false, null, null);
    if (choice === "indefinite") return setStorePause(getDb(), actor, storeId(formData), true, null, message);
    if (!PAUSE_MINUTES.has(choice)) throw new InputError("Pilih berapa lama pesanan dijeda.");
    const until = new Date(Date.now() + Number(choice) * 60_000);
    return setStorePause(getDb(), actor, storeId(formData), true, until, message);
  });
}

// ---------------------------------------------------------------- POS

/** Queues the store's menu for its POS (ADR-007: the POS receives a flattened copy). */
export async function pushMenuToPosAction(slug: string, _prev: ActionState, formData: FormData) {
  return run("pos_menu_push_requested", slug, "menu.write", async (actor) => {
    const jobId = await enqueueMenuPush(getDb(), actor, storeId(formData));
    if (!jobId) throw new InputError("Toko ini belum tersambung ke POS.");
  });
}

// ---------------------------------------------------------------- settings

/**
 * Reads the settings a form sends. A store form sends `mode:<key>` = inherit|own; "inherit" clears the
 * override. The merchant form sends every value.
 */
function readSettings(formData: FormData, keys: readonly SettingKey[], perStore: boolean) {
  const changes: Partial<Record<SettingKey, SettingValue>> = {};
  for (const key of keys) {
    const fieldDef = FIELD_BY_KEY.get(key)!;
    if (perStore && field(formData, `mode:${key}`) !== "own") {
      if (formData.has(`mode:${key}`)) changes[key] = null;
      continue;
    }
    if (!formData.has(key) && fieldDef.kind.type !== "bool") continue;
    // An unticked checkbox sends nothing; the hidden "false" before it carries the value.
    const values = formData.getAll(key).map(String);
    const raw = fieldDef.kind.type === "bool" ? (values.includes("true") ? "true" : "false") : (values[0] ?? "");
    const saved = formData.get(`saved:${key}`);
    const parsed = parseSetting(fieldDef, raw, typeof saved === "string" ? saved : undefined);
    if (!parsed.ok) throw new InputError(parsed.error);
    changes[key] = parsed.value;
  }
  return changes;
}

export async function saveMerchantSettingsAction(slug: string, _prev: ActionState, formData: FormData) {
  return run("merchant_settings_saved", slug, "store.write", (actor) =>
    saveMerchantSettings(getDb(), actor, readSettings(formData, SETTING_FIELDS.map((f) => f.key), false)),
  );
}

export async function saveStoreSettingsAction(slug: string, _prev: ActionState, formData: FormData) {
  return run("store_settings_saved", slug, "store.write", async (actor) => {
    const version = field(formData, "version");
    if (!/^\d+$/.test(version)) throw new InputError("Muat ulang halaman lalu simpan lagi.");
    const changes = readSettings(formData, STORE_FIELDS.map((f) => f.key), true);
    await saveStoreSettings(getDb(), actor, storeId(formData), changes, Number(version));
  });
}

// ---------------------------------------------------------------- tables

export async function updateTableAction(slug: string, _prev: ActionState, formData: FormData) {
  return run("table_updated", slug, "store.write", async (actor) => {
    const tableId = field(formData, "tableId");
    if (!isUuid(tableId)) throw new InputError("Meja tidak ditemukan.");
    const input = parseTableInput({
      code: field(formData, "code"),
      area: field(formData, "area"),
      capacity: field(formData, "capacity"),
      isActive: formData.get("isActive") === "on",
    });
    await updateTable(getDb(), actor, tableId, input);
  });
}

// ---------------------------------------------------------------- order forms and order modes (ADR-038)

/** Reads the editor's `fields` JSON; its rules are checked by the service. */
function readFormFields(formData: FormData): unknown {
  try {
    return JSON.parse(field(formData, "fields") || "[]");
  } catch {
    throw new InputError("Isian form tidak terbaca. Muat ulang halaman.");
  }
}

export async function saveFormTemplateAction(slug: string, _prev: ActionState, formData: FormData) {
  return run("form_template_saved", slug, "store.write", async (actor) => {
    const id = optionalId(formData, "templateId", "Form tidak ditemukan. Muat ulang halaman.");
    const saved = await saveFormTemplate(getDb(), actor, { id, name: field(formData, "name"), fields: readFormFields(formData) });
    // A new form opens where it now sits in the list, so the empty editor below starts fresh.
    if (!id) return `/admin/m/${slug}/forms#form-${saved}`;
  });
}

export async function deleteFormTemplateAction(slug: string, _prev: ActionState, formData: FormData) {
  return run("form_template_deleted", slug, "store.write", async (actor) => {
    const id = optionalId(formData, "templateId", "Form tidak ditemukan. Muat ulang halaman.");
    if (!id) throw new InputError("Form tidak ditemukan. Muat ulang halaman.");
    await deleteFormTemplate(getDb(), actor, id);
  });
}

export async function saveOrderModeAction(slug: string, _prev: ActionState, formData: FormData) {
  return run("order_mode_saved", slug, "store.write", async (actor) => {
    const formTemplateId = optionalId(formData, "formTemplateId", "Form tidak ditemukan. Muat ulang halaman.");
    if (!formTemplateId) throw new InputError("Pilih form yang diisi tamu di mode ini.");
    await saveOrderMode(getDb(), actor, storeId(formData), {
      id: optionalId(formData, "modeId", "Mode tidak ditemukan. Muat ulang halaman."),
      name: field(formData, "name"),
      baseChannel: field(formData, "baseChannel"),
      formTemplateId,
      isEnabled: formData.get("isEnabled") === "on",
    });
  });
}

export async function deleteOrderModeAction(slug: string, _prev: ActionState, formData: FormData) {
  return run("order_mode_deleted", slug, "store.write", async (actor) => {
    const modeId = optionalId(formData, "modeId", "Mode tidak ditemukan. Muat ulang halaman.");
    if (!modeId) throw new InputError("Mode tidak ditemukan. Muat ulang halaman.");
    await deleteOrderMode(getDb(), actor, storeId(formData), modeId);
  });
}

// ---------------------------------------------------------------- copy from another store

/** The source, the target (`storeId`) and the groups a copy form sends. */
function readCopyRequest(formData: FormData): CopyRequest {
  const sourceStoreId = field(formData, "sourceStoreId");
  if (!isUuid(sourceStoreId)) throw new InputError("Pilih toko sumber.");
  return { sourceStoreId, targetStoreId: storeId(formData), groups: parseCopyGroups(formData.getAll("groups").map(String)) };
}

export interface CopyPreviewState {
  error?: string;
  preview?: CopyPreview;
}

/** Shows what a copy would change. Writes nothing, so it is not a tracked Studio action. */
export async function previewStoreCopyAction(slug: string, _prev: CopyPreviewState, formData: FormData): Promise<CopyPreviewState> {
  const { access } = await requireMerchant(slug);
  if (!hasPermission(access, "store.write")) return { error: "Akun Anda tidak punya izin untuk perubahan ini." };
  const actor = { merchantId: access.merchantId, membershipId: access.membershipId };
  try {
    return { preview: await previewStoreCopy(getDb(), actor, (code) => hasPermission(access, code), readCopyRequest(formData)) };
  } catch (error) {
    if (error instanceof InputError || error instanceof StoreCopyError) return { error: error.message };
    throw error;
  }
}

export async function copyStoreAction(slug: string, _prev: ActionState, formData: FormData) {
  return run("store_setup_copied", slug, "store.write", async (actor, can) => {
    const fingerprint = field(formData, "fingerprint");
    if (!/^[0-9a-f]{64}$/.test(fingerprint)) throw new InputError("Lihat perubahan dulu sebelum menyalin.");
    await copyStoreConfig(getDb(), actor, can, { ...readCopyRequest(formData), fingerprint });
  });
}
