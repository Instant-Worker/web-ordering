"use server";

import { revalidatePath } from "next/cache";
import { readColumnMap, REPORT_KINDS, type ReportKind } from "@/lib/recon/settlement";
import type { UploadState } from "@/lib/recon/upload-state";
import { consumeRate } from "@/server/limits";
import { importReport, previewReport } from "@/server/recon/upload";
import { saveLateRules } from "@/server/recon/level2";
import type { ActionState } from "@/components/admin/action-state";
import type { StudioAction } from "@/lib/telemetry/events";
import { hasPermission } from "@/server/auth/policy";
import { requireMerchant } from "@/server/auth/session";
import { getDb } from "@/server/db/client";
import { explainMatch, ReconError, undoExplained, type ReconActor } from "@/server/recon/level1";
import { storeReach } from "@/server/stores/reach";
import { trackStaffAction, trackStaffActionDenied, trackStaffActionRejected } from "@/server/telemetry/staff";

/** Notes are for people with `recon.upload` (the owner by default); seeing the page asks `recon.read`. */
async function run(action: StudioAction, slug: string, change: (actor: ReconActor) => Promise<void>): Promise<ActionState> {
  const context = await requireMerchant(slug);
  const { access } = context;
  if (!hasPermission(access, "recon.read") || !hasPermission(access, "recon.upload")) {
    trackStaffActionDenied(action, context);
    return { error: "Akun Anda tidak punya izin menandai selisih rekonsiliasi." };
  }
  if (!access.membershipId) return { error: "Akun Anda tidak punya izin menandai selisih rekonsiliasi." };
  const reach = await storeReach(access.merchantId, access.membershipId);
  try {
    await change({ merchantId: access.merchantId, storeIds: reach ? [...reach] : null, membershipId: access.membershipId });
  } catch (error) {
    if (error instanceof ReconError) {
      trackStaffActionRejected(action, context, "rule");
      return { error: error.message };
    }
    throw error;
  }
  trackStaffAction("studio", action, context);
  revalidatePath(`/admin/m/${slug}/reconciliation`);
  return { saved: Date.now() };
}

export async function explainAction(slug: string, matchKey: string, _prev: ActionState, formData: FormData): Promise<ActionState> {
  const note = formData.get("note");
  return run("recon_explained", slug, (actor) => explainMatch(getDb(), actor, matchKey, typeof note === "string" ? note : null));
}

export async function undoExplainAction(slug: string, matchKey: string, _prev: ActionState, formData: FormData): Promise<ActionState> {
  const note = formData.get("note");
  return run("recon_explained_undone", slug, (actor) => undoExplained(getDb(), actor, matchKey, typeof note === "string" ? note : null));
}

const FORM_TEXT = (formData: FormData, name: string) => {
  const value = formData.get(name);
  return typeof value === "string" ? value : "";
};

/**
 * Preview or import of one Midtrans report. Needs `recon.read` and `recon.upload`; the merchant is the session's,
 * never a form value. A preview writes nothing; an import is idempotent by file hash and row hash.
 */
export async function uploadAction(slug: string, _prev: UploadState, formData: FormData): Promise<UploadState> {
  const context = await requireMerchant(slug);
  const { access } = context;
  if (!hasPermission(access, "recon.read") || !hasPermission(access, "recon.upload") || !access.membershipId) {
    trackStaffActionDenied("recon_report_uploaded", context);
    return { error: "Akun Anda tidak punya izin mengunggah laporan rekonsiliasi." };
  }
  const kind = FORM_TEXT(formData, "kind") as ReportKind;
  if (!REPORT_KINDS.includes(kind)) return { error: "Pilih jenis laporan." };
  const file = formData.get("file");
  if (!(file instanceof File) || file.size === 0) return { error: "Pilih berkas CSV laporan Midtrans." };
  if (!/\.csv$/i.test(file.name)) return { error: "Berkas harus .csv. Untuk Excel, ekspor atau simpan sebagai CSV. Untuk berkas .7z dari email, ekstrak dulu dengan password dari email kedua." };
  const map = readColumnMap({
    headerRow: FORM_TEXT(formData, "headerRow"),
    orderId: FORM_TEXT(formData, "orderId"),
    transactionId: FORM_TEXT(formData, "transactionId"),
    gross: FORM_TEXT(formData, "gross"),
    fees: FORM_TEXT(formData, "fees").split(",").map((t) => t.trim()).filter(Boolean),
    net: FORM_TEXT(formData, "net"),
    settledOn: FORM_TEXT(formData, "settledOn"),
    paymentType: FORM_TEXT(formData, "paymentType"),
    status: FORM_TEXT(formData, "status"),
    thousands: FORM_TEXT(formData, "thousands"),
    decimal: FORM_TEXT(formData, "decimal"),
    dateFormat: FORM_TEXT(formData, "dateFormat"),
  });
  if (!map) return { error: "Pemetaan kolom belum lengkap: isi kolom jumlah kotor, dan kolom id pesanan atau id transaksi." };
  const db = getDb();
  try {
    const bytes = new Uint8Array(await file.arrayBuffer());
    if (FORM_TEXT(formData, "intent") !== "import") {
      const p = previewReport(bytes, map, kind);
      return {
        preview: {
          rowCount: p.rowCount, okCount: p.lines.length, errorCount: p.errorCount, errors: p.errors.slice(0, 10),
          sample: p.lines.slice(0, 5).map((l) => ({ row: l.rowNo, orderId: l.orderId, transactionId: l.transactionId, gross: l.gross, fee: l.fee, net: l.net, settledOn: l.settledOn })),
        },
      };
    }
    if (!(await consumeRate(db, "recon_upload_merchant", access.merchantId))) return { error: "Terlalu banyak unggahan hari ini. Coba lagi besok." };
    const r = await importReport(db, { merchantId: access.merchantId, membershipId: access.membershipId }, kind, bytes, map);
    trackStaffAction("studio", "recon_report_uploaded", context);
    revalidatePath(`/admin/m/${slug}/reconciliation`);
    return { result: { duplicateAt: r.duplicateFile?.at.toISOString() ?? null, rowCount: r.rowCount, added: r.added, skipped: r.skipped, errorCount: r.errorCount, errors: r.errors.slice(0, 50) } };
  } catch (error) {
    if (error instanceof ReconError) {
      trackStaffActionRejected("recon_report_uploaded", context, "rule");
      return { error: error.message };
    }
    throw error;
  }
}

/** Late limits in business days (R-REK-02): a default and, optionally, one per method group. Blank = the default. */
export async function saveLateAction(slug: string, _prev: ActionState, formData: FormData): Promise<ActionState> {
  const days = (name: string) => {
    const text = FORM_TEXT(formData, name).trim();
    return text === "" ? null : /^\d{1,2}$/.test(text) && Number(text) <= 60 ? Number(text) : NaN;
  };
  const def = days("default");
  const groups = Object.fromEntries((["qris", "ewallet", "va", "card"] as const).map((g) => [g, days(g)]));
  if (def === null || Number.isNaN(def) || Object.values(groups).some((d) => Number.isNaN(d))) return { error: "Isi hari kerja dengan angka 0 sampai 60." };
  return run("recon_late_saved", slug, async (actor) => {
    await saveLateRules(getDb(), actor.merchantId, { default: def, groups: Object.fromEntries(Object.entries(groups).filter(([, d]) => d !== null)) as Record<string, number> });
  });
}
