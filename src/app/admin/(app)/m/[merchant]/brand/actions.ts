"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import type { ActionState } from "@/components/admin/action-state";
import { hasPermission } from "@/server/auth/policy";
import { requireMerchant } from "@/server/auth/session";
import {
  BrandError,
  createBrand,
  deleteBrand,
  isBrandImageSlot,
  parseBrandInput,
  parseStoreBrands,
  saveBrand,
  setBrandImage,
  setStoreBrands,
  setStoreCover,
} from "@/server/brand/brand";
import { BrandImageError } from "@/server/brand/images";
import { applyTemplate, discardThemeDraft, getThemeEditor, publishTheme, revertTheme, saveThemeDraft } from "@/server/brand/theme";
import { normalizeHex } from "@/lib/brand/palette";
import { sanitizeOverrides } from "@/lib/brand/themes";
import { getDb } from "@/server/db/client";
import type { Actor } from "@/server/menu/service";
import { getObjectStorage } from "@/server/storage/object-storage";
import { trackStaffAction, trackStaffActionDenied, trackStaffActionRejected } from "@/server/telemetry/staff";
import type { StudioAction } from "@/lib/telemetry/events";

const field = (formData: FormData, name: string) => String(formData.get(name) ?? "");

/** The brand a form is for: empty means the main brand (ADR-049); the service checks the id is the merchant's. */
const brandOf = (formData: FormData) => field(formData, "brandId") || null;

async function run(
  action: StudioAction,
  slug: string,
  permission: "brand.manage" | "store.write",
  change: (actor: Actor) => Promise<string | void>,
): Promise<ActionState> {
  let notice: string | void;
  const context = await requireMerchant(slug);
  const { access } = context;
  if (!hasPermission(access, permission)) {
    trackStaffActionDenied(action, context);
    return { error: permission === "brand.manage" ? "Akun Anda tidak punya izin mengubah brand." : "Akun Anda tidak punya izin mengubah toko." };
  }
  try {
    notice = await change({ merchantId: access.merchantId, membershipId: access.membershipId });
  } catch (error) {
    if (error instanceof BrandError || error instanceof BrandImageError) {
      trackStaffActionRejected(action, context, "input");
      return { error: error.message };
    }
    throw error;
  }
  trackStaffAction("studio", action, context);
  // Brand colours and names show on every page of the merchant, in Studio and in Servana Order.
  revalidatePath(`/admin/m/${slug}`, "layout");
  revalidatePath("/order", "layout");
  return { saved: Date.now(), ...(notice ? { notice } : {}) };
}

function storage() {
  const configured = getObjectStorage();
  if (!configured) throw new BrandError("Upload gambar belum diaktifkan di server ini.");
  return configured;
}

async function fileBytes(formData: FormData): Promise<Uint8Array | null> {
  if (field(formData, "intent") === "remove") return null;
  const file = formData.get("image");
  if (!(file instanceof File) || file.size === 0) throw new BrandError("Pilih file gambar dulu.");
  return new Uint8Array(await file.arrayBuffer());
}

function textFields(formData: FormData): Record<string, string> {
  const form: Record<string, string> = {};
  for (const [key, value] of formData.entries()) if (typeof value === "string") form[key] = value;
  return form;
}

export async function saveBrandAction(slug: string, _prev: ActionState, formData: FormData) {
  return run("brand_saved", slug, "brand.manage", async (actor) => {
    const version = Number(field(formData, "version"));
    if (!Number.isInteger(version) || version < 0) throw new BrandError("Muat ulang halaman lalu coba lagi.");
    await saveBrand(getDb(), actor, parseBrandInput(textFields(formData)), version, brandOf(formData));
  });
}

export async function brandImageAction(slug: string, _prev: ActionState, formData: FormData) {
  return run("brand_image_saved", slug, "brand.manage", async (actor) => {
    const slot = field(formData, "slot");
    if (!isBrandImageSlot(slot)) throw new BrandError("Jenis gambar tidak dikenal.");
    await setBrandImage(getDb(), storage(), actor, slot, await fileBytes(formData), brandOf(formData));
  });
}

export async function storeCoverAction(slug: string, _prev: ActionState, formData: FormData) {
  return run("store_cover_saved", slug, "store.write", async (actor) => {
    await setStoreCover(getDb(), storage(), actor, field(formData, "storeId"), await fileBytes(formData));
  });
}

/** Adds a brand, then opens its page so staff set its logo and colours next. */
export async function createBrandAction(slug: string, _prev: ActionState, formData: FormData) {
  let created = "";
  const state = await run("brand_created", slug, "brand.manage", async (actor) => {
    created = await createBrand(getDb(), actor, field(formData, "brandName"));
  });
  if (state.error) return state;
  redirect(`/admin/m/${slug}/brand?brand=${created}`);
}

export async function deleteBrandAction(slug: string, _prev: ActionState, formData: FormData) {
  const state = await run("brand_deleted", slug, "brand.manage", async (actor) => {
    const brandId = brandOf(formData);
    if (!brandId) throw new BrandError("Brand utama tidak bisa dihapus.");
    await deleteBrand(getDb(), getObjectStorage(), actor, brandId);
  });
  if (state.error) return state;
  redirect(`/admin/m/${slug}/brand`);
}

export async function storeBrandsAction(slug: string, _prev: ActionState, formData: FormData) {
  return run("store_brands_saved", slug, "brand.manage", async (actor) => {
    await setStoreBrands(getDb(), actor, parseStoreBrands(textFields(formData)));
  });
}

const WARNING_NOTICE = "Ada warna yang tidak terbaca di atas teks. Warna Anda tetap disimpan; lihat sarannya di bawah.";

/**
 * One form for the theme template: the button pressed (`intent`) says what to do. Everything but
 * "publish" only changes the draft, which guests never see; a colour that no text reads on is saved as
 * chosen and comes back as a warning (never a refusal).
 */
export async function themeAction(slug: string, _prev: ActionState, formData: FormData) {
  return run("brand_theme_changed", slug, "brand.manage", async (actor) => {
    const db = getDb();
    const brandId = brandOf(formData);
    const version = Number(field(formData, "version"));
    if (!Number.isInteger(version) || version < 0) throw new BrandError("Muat ulang halaman lalu coba lagi.");
    const intent = field(formData, "intent");
    const editor = await getThemeEditor(db, actor, brandId);
    if (!editor) throw new BrandError("Brand tidak ditemukan.");
    const base = editor.draft ?? editor.live;
    const withWarning = (issues: { severity: string }[], done: string) => (issues.some((i) => i.severity === "warning") ? `${done} ${WARNING_NOTICE}` : done);
    if (intent === "apply") {
      const scope = field(formData, "scope") === "warna" ? "struktur-font-warna" : "struktur-font";
      const { issues } = await applyTemplate(db, actor, brandId, field(formData, "templateKey"), scope, version);
      return withWarning(issues, "Template masuk ke draf. Tamu belum melihatnya sampai Anda menerbitkan.");
    }
    if (intent === "save") {
      const raw = { cardLayout: field(formData, "cardLayout"), density: field(formData, "density"), radius: Number(field(formData, "radius")), headerStyle: field(formData, "headerStyle") };
      const { issues } = await saveThemeDraft(db, actor, brandId, { ...base, overrides: sanitizeOverrides(raw) }, version);
      return withWarning(issues, "Draf tersimpan. Tamu belum melihatnya sampai Anda menerbitkan.");
    }
    if (intent.startsWith("color:")) {
      const [, token, hex] = intent.split(":");
      const color = normalizeHex(hex ?? "");
      if (!color || (token !== "primary" && token !== "secondary" && token !== "accent")) throw new BrandError("Warna tidak dikenal.");
      const { issues } = await saveThemeDraft(db, actor, brandId, { ...base, colors: { ...base.colors, [token]: color } }, version);
      return withWarning(issues, "Warna di draf diganti. Warna brand berubah setelah draf diterbitkan.");
    }
    if (intent === "publish") {
      await publishTheme(db, actor, brandId, version);
      return "Tema diterbitkan. Tamu sudah melihatnya.";
    }
    if (intent === "discard") {
      await discardThemeDraft(db, actor, brandId);
      return "Draf dibuang.";
    }
    if (intent === "revert") {
      await revertTheme(db, actor, brandId, version);
      return "Tampilan sebelumnya masuk ke draf. Terbitkan bila sudah sesuai.";
    }
    if (intent === "update") {
      if (!editor.updateAvailable) throw new BrandError("Template ini sudah versi terbaru.");
      const { issues } = await applyTemplate(db, actor, brandId, editor.live.templateKey, "struktur-font", version);
      return withWarning(issues, "Versi terbaru template masuk ke draf. Tinjau lalu terbitkan.");
    }
    throw new BrandError("Pilihan tidak dikenal.");
  });
}
