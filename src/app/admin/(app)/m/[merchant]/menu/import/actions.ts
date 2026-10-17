"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { getMenuAssistant } from "@/server/ai/anthropic";
import { consumeRate } from "@/server/limits";
import {
  MENU_FILES_MAX,
  MENU_FILES_MAX_BYTES,
  MENU_FILE_TYPES,
  AI_LIMIT_MESSAGE,
  MenuAssistantError,
  sniffMenuFileType,
  type MenuFile,
  type MenuFileType,
} from "@/server/ai/menu-assistant";
import { hasPermission } from "@/server/auth/policy";
import { requireMerchant } from "@/server/auth/session";
import { getDb } from "@/server/db/client";
import { CSV_MAX_BYTES, parseMenuCsv } from "@/server/menu/csv-draft";
import { flagUncertainPrices, parseMenuDraft, type MenuDraft } from "@/server/menu/draft";
import { importMenuDraft } from "@/server/menu/import";
import { trackServer } from "@/server/telemetry/posthog";
import { aiAssistEnabled, staffActor, trackAiUse } from "@/server/telemetry/staff";

export interface ExtractState {
  error?: string;
  draft?: MenuDraft;
}

export interface ImportState {
  error?: string;
}

async function requireMenuWriter(slug: string) {
  const context = await requireMerchant(slug);
  const { access } = context;
  if (!hasPermission(access, "menu.write")) return null;
  return {
    context,
    actor: { merchantId: access.merchantId, membershipId: access.membershipId },
    canSetPrices: hasPermission(access, "menu.price"),
  };
}

export async function extractMenuAction(slug: string, _prev: ExtractState, formData: FormData): Promise<ExtractState> {
  const writer = await requireMenuWriter(slug);
  if (!writer) return { error: "Akun Anda tidak punya izin mengubah menu." };
  const assistant = getMenuAssistant();
  if (!assistant || !(await aiAssistEnabled(writer.context))) return { error: "AI belum aktif di server ini. Masukkan menu secara manual." };

  const uploads = formData.getAll("files").filter((value): value is File => value instanceof File && value.size > 0);
  if (uploads.length === 0) return { error: "Pilih foto atau PDF menu." };
  if (uploads.length > MENU_FILES_MAX) return { error: `Maksimal ${MENU_FILES_MAX} file sekali baca.` };
  const total = uploads.reduce((sum, file) => sum + file.size, 0);
  if (total > MENU_FILES_MAX_BYTES) return { error: "Total file maksimal 10 MB. Kecilkan foto atau upload per halaman." };
  if (uploads.some((file) => !MENU_FILE_TYPES.includes(file.type as MenuFileType))) {
    return { error: "File harus foto JPG, PNG, WebP, atau PDF." };
  }

  const files: MenuFile[] = await Promise.all(
    uploads.map(async (file) => ({ mediaType: file.type as MenuFileType, data: Buffer.from(await file.arrayBuffer()) })),
  );
  // The browser names the type; the first bytes say what the file really is.
  if (files.some((file) => sniffMenuFileType(file.data) !== file.mediaType)) {
    return { error: "File harus foto JPG, PNG, WebP, atau PDF." };
  }
  if (!(await consumeRate(getDb(), "ai_merchant", writer.actor.merchantId))) return { error: AI_LIMIT_MESSAGE };
  let raw: unknown;
  try {
    raw = await assistant.extractMenu(files);
  } catch (error) {
    if (error instanceof MenuAssistantError) {
      trackAiUse(writer.context, "extract_menu", { ok: false, reason: "provider" });
      return { error: error.message };
    }
    throw error;
  }
  const parsed = parseMenuDraft(raw);
  if (!parsed.ok) {
    trackAiUse(writer.context, "extract_menu", { ok: false, reason: "unreadable" });
    return { error: "AI tidak bisa membaca menu ini. Coba foto yang lebih jelas." };
  }
  if (parsed.value.dishes.length === 0) {
    trackAiUse(writer.context, "extract_menu", { ok: false, reason: "empty" });
    return { error: "Tidak ada item yang terbaca. Pastikan foto berisi menu." };
  }
  trackAiUse(writer.context, "extract_menu", { ok: true, dishCount: parsed.value.dishes.length, fileCount: files.length });
  // Unclear prices are marked for the owner to confirm; the AI cannot confirm them itself.
  return { draft: flagUncertainPrices(parsed.value) };
}

/** A CSV file saved from Excel or Sheets, read into the same draft the review screen edits. No AI involved. */
export async function readCsvAction(slug: string, _prev: ExtractState, formData: FormData): Promise<ExtractState> {
  const writer = await requireMenuWriter(slug);
  if (!writer) return { error: "Akun Anda tidak punya izin mengubah menu." };
  const file = formData.get("file");
  if (!(file instanceof File) || file.size === 0) return { error: "Pilih file CSV menu." };
  if (file.size > CSV_MAX_BYTES) return { error: "File maksimal 1 MB. Pisahkan menu jadi beberapa file." };
  const bytes = Buffer.from(await file.arrayBuffer());
  // An .xlsx is a zip ("PK"): say what to do instead of showing garbage rows.
  if (bytes[0] === 0x50 && bytes[1] === 0x4b) return { error: "Ini file Excel (.xlsx). Di Excel pilih Simpan sebagai, lalu CSV, dan upload file itu." };
  const parsed = parseMenuCsv(bytes.toString("utf8"));
  if (!parsed.ok) return { error: parsed.error };
  return { draft: parsed.value };
}

export async function importMenuAction(slug: string, _prev: ImportState, formData: FormData): Promise<ImportState> {
  const writer = await requireMenuWriter(slug);
  if (!writer) return { error: "Akun Anda tidak punya izin mengubah menu." };
  let raw: unknown;
  try {
    raw = JSON.parse(String(formData.get("draft") ?? ""));
  } catch {
    return { error: "Data menu rusak. Muat ulang halaman." };
  }
  const parsed = parseMenuDraft(raw);
  if (!parsed.ok) return { error: parsed.error };
  if (parsed.value.dishes.length === 0) return { error: "Tidak ada item untuk disimpan." };

  try {
    // Staff without menu.price may import names and choices; every dish then waits inactive for its price.
    await importMenuDraft(getDb(), writer.actor, parsed.value, { canSetPrices: writer.canSetPrices });
  } catch (error) {
    const pg = error as { code?: string; message?: string };
    if (pg.code === "P0001" && pg.message?.startsWith("customization")) {
      return { error: "Salah satu pilihan membuat kustomisasi terlalu dalam atau berputar. Hapus grup itu lalu simpan lagi." };
    }
    throw error;
  }
  trackServer(
    "studio.menu_imported",
    {
      merchant_id: writer.actor.merchantId,
      dish_count: parsed.value.dishes.length,
      category_count: new Set(parsed.value.dishes.map((dish) => dish.category)).size,
    },
    staffActor(writer.context),
  );
  revalidatePath(`/admin/m/${slug}`, "layout");
  // During sign-up the next stop is the "Siap terima pesanan" card on Ringkasan.
  redirect(formData.get("next") === "home" ? `/admin/m/${slug}` : `/admin/m/${slug}/menu`);
}
