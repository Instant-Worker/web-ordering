"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import type { ActionState } from "@/components/admin/action-state";
import { hasPermission } from "@/server/auth/policy";
import { requireMerchant } from "@/server/auth/session";
import { getDb } from "@/server/db/client";
import { PaymentProviderError } from "@/lib/integrations/payment-provider";
import type { StoreMethodMode } from "@/components/admin/PayStoreMethodSelect";
import { payClientFor, type PayPaymentProvider, type PayTest, type PayTestState } from "@/server/payments/pay/client";
import { ensureOrderMethod } from "@/server/payments/pay/order-methods";
import { isMethodNotOffered } from "@/lib/payments/pay-channels";
import { PAY_PROVIDER } from "./setup";
import { noteProblem, parseRefundAmount, REFUND_REASONS } from "@/server/payments/pay/history";
import { accessibleStoreIds } from "@/server/stores/access";
import { listStores } from "@/server/stores/config";
import { trackStaffAction, trackStaffActionDenied, trackStaffActionRejected } from "@/server/telemetry/staff";
import type { StudioAction } from "@/lib/telemetry/events";

const PROVIDER = /^[a-z][a-z0-9_]{1,31}$/;
const METHOD = /^[a-z][a-z0-9_]{1,31}$/;

const detailOf = (error: PaymentProviderError) => (error.detail ?? {}) as { status?: number; code?: string | null; message?: string | null };

/** What staff read when Pay refuses or cannot be reached. Pay's own words are only used for rules, never for faults. */
function explain(error: PaymentProviderError): string {
  const { status, code, message } = detailOf(error);
  if (code === "merchant_not_granted" || code === "merchant_not_found") return "Merchant ini belum didaftarkan di Servana Pay. Hubungi tim Servana.";
  if (code === "gateway_not_connected") return "Sambungkan gateway dulu.";
  if (code === "store_id_in_use") return "Toko ini sudah terdaftar di merchant lain di Servana Pay. Hubungi tim Servana.";
  if (code === "method_not_supported") return "Metode ini tidak didukung gateway.";
  if (code === "store_not_found") return "Toko tidak ditemukan.";
  if (code === "payment_not_found" || code === "refund_not_found") return "Pembayaran atau refund tidak ditemukan.";
  if (code === "payment_not_refundable") return "Pembayaran ini belum berhasil atau sudah dikembalikan seluruhnya.";
  if (code === "refund_exceeds_paid") {
    const left = /(\d+)/.exec(message ?? "")?.[1];
    return left ? `Jumlah melebihi sisa yang bisa dikembalikan: Rp${Number(left).toLocaleString("id-ID")}.` : "Jumlah melebihi sisa yang bisa dikembalikan.";
  }
  if (code === "idempotency_key_reused" || code === "invalid_idempotency_key") return "Pengajuan ini bentrok dengan pengajuan sebelumnya. Tutup rincian, buka lagi, lalu coba lagi.";
  if (code === "refund_not_manual") return "Refund ini tidak menunggu transfer manual.";
  if (status === undefined || status >= 500 || code === "provider_unavailable") return "Gateway atau Servana Pay sedang tidak bisa dihubungi. Coba lagi sebentar lagi.";
  return message ?? "Servana Pay menolak permintaan.";
}

async function run(action: StudioAction, slug: string, permission: "integration.manage" | "payment.config", change: (pay: PayPaymentProvider, merchantId: string, membershipId: string | null, staffName: string) => Promise<void>): Promise<ActionState> {
  const context = await requireMerchant(slug);
  const { access } = context;
  if (!hasPermission(access, permission)) {
    trackStaffActionDenied(action, context);
    return { error: "Akun Anda tidak punya izin untuk ini." };
  }
  const pay = payClientFor(access.merchantId);
  if (!pay) return { error: "Servana Pay belum disambungkan di server ini." };
  try {
    await change(pay, access.merchantId, access.membershipId, context.user.fullName);
  } catch (error) {
    if (error instanceof PaymentProviderError) {
      trackStaffActionRejected(action, context, error.retryable ? "storage" : "rule");
      return { error: explain(error) };
    }
    throw error;
  }
  trackStaffAction("studio", action, context);
  revalidatePath(`/admin/m/${slug}/payments/pay`);
  revalidatePath(`/admin/m/${slug}/payments/history`);
  return { saved: Date.now() };
}

/** "Sambungkan": registers the store in Pay, makes sure the gateway is connected for the merchant, and opens the store's page. */
export async function connectPayStoreAction(slug: string, storeId: string): Promise<ActionState> {
  const result = await run("pay_gateway_connected", slug, "integration.manage", async (pay, merchantId, membershipId) => {
    const store = (await listStores(getDb(), merchantId, membershipId)).find((s) => s.id === storeId && s.isActive);
    if (!store) throw new PaymentProviderError("Toko tidak ditemukan.", false, { status: 404, code: "store_not_found", message: "Toko tidak ditemukan." });
    await pay.putStore(store.id, store.name);
    await pay.connectGateway(PAY_PROVIDER);
  });
  if (result.saved) redirect(`/admin/m/${slug}/payments/pay/${storeId}`);
  return result;
}

const ACCOUNT_ID = /^[A-Za-z0-9_-]{1,64}$/;

/** The merchant's own Singapay account id; empty clears it so the deployment's account is used. Changing it needs a new test. */
export async function savePayAccountAction(slug: string, _state: ActionState, formData: FormData): Promise<ActionState> {
  const value = String(formData.get("account_id") ?? "").trim();
  if (value && !ACCOUNT_ID.test(value)) return { error: "ID akun hanya boleh huruf, angka, strip, dan garis bawah (maksimal 64)." };
  return run("pay_account_saved", slug, "integration.manage", async (pay) => {
    await pay.putAccount(PAY_PROVIDER, value || null);
  });
}

/** The switch of one method for every store of the merchant. Limits are kept as they are in Pay. */
export async function setPayMethodAction(slug: string, provider: string, method: string, limits: { min: number | null; max: number | null }, enabled: boolean): Promise<ActionState> {
  return run("pay_method_saved", slug, "payment.config", async (pay, merchantId) => {
    if (!PROVIDER.test(provider) || !METHOD.test(method)) throw new PaymentProviderError("Metode tidak dikenal.", false, { status: 422, code: "method_not_supported", message: "Metode tidak dikenal." });
    if (enabled && isMethodNotOffered(method)) throw new PaymentProviderError("Kartu belum tersedia.", false, { status: 422, code: "method_not_supported", message: "Kartu belum tersedia." });
    await pay.putMethod(provider, method, { enabled, minAmount: limits.min, maxAmount: limits.max });
    if (enabled) await ensureOrderMethod(getDb(), merchantId, method);
  });
}

/**
 * The setting of one method for one store: follow the merchant-wide switch, or be on or off for this store alone.
 * "Bayar di kasir" is not here: it is never a gateway method and stays on.
 */
export async function setPayStoreMethodAction(slug: string, storeId: string, provider: string, method: string, limits: { min: number | null; max: number | null }, mode: StoreMethodMode): Promise<ActionState> {
  return run("pay_store_method_saved", slug, "payment.config", async (pay, merchantId, membershipId) => {
    if (!PROVIDER.test(provider) || !METHOD.test(method) || !["inherit", "on", "off"].includes(mode)) throw new PaymentProviderError("Metode tidak dikenal.", false, { status: 422, code: "method_not_supported", message: "Metode tidak dikenal." });
    if (!(await listStores(getDb(), merchantId, membershipId)).some((s) => s.id === storeId)) throw new PaymentProviderError("Toko tidak ditemukan.", false, { status: 404, code: "store_not_found", message: "Toko tidak ditemukan." });
    if (mode === "on" && isMethodNotOffered(method)) throw new PaymentProviderError("Kartu belum tersedia.", false, { status: 422, code: "method_not_supported", message: "Kartu belum tersedia." });
    if (mode === "inherit") await pay.clearMethod(provider, method, storeId);
    else await pay.putMethod(provider, method, { enabled: mode === "on", minAmount: limits.min, maxAmount: limits.max, storeId });
    if (mode === "on") await ensureOrderMethod(getDb(), merchantId, method);
  });
}

export type PayTestStart = { test: PayTest } | { error: string };

export async function startPayTestAction(slug: string, provider: string): Promise<PayTestStart> {
  const context = await requireMerchant(slug);
  if (!hasPermission(context.access, "integration.manage")) {
    trackStaffActionDenied("pay_test_started", context);
    return { error: "Akun Anda tidak punya izin untuk ini." };
  }
  const pay = payClientFor(context.access.merchantId);
  if (!pay || !PROVIDER.test(provider)) return { error: "Servana Pay belum disambungkan di server ini." };
  try {
    const test = await pay.startTest(provider);
    trackStaffAction("studio", "pay_test_started", context);
    return { test };
  } catch (error) {
    if (error instanceof PaymentProviderError) return { error: explain(error) };
    throw error;
  }
}

export type PayTestCheck = { state: PayTestState } | { error: string };

export async function checkPayTestAction(slug: string, provider: string, testId: string): Promise<PayTestCheck> {
  const context = await requireMerchant(slug);
  const pay = payClientFor(context.access.merchantId);
  if (!hasPermission(context.access, "integration.manage") || !pay || !PROVIDER.test(provider)) return { error: "Tidak bisa memeriksa uji." };
  try {
    const state = await pay.checkTest(provider, testId);
    if (state === "paid") revalidatePath(`/admin/m/${slug}/payments/pay`);
    return { state };
  } catch (error) {
    if (error instanceof PaymentProviderError) return { error: explain(error) };
    throw error;
  }
}

/** Only staff who see every store handle the merchant's money in Pay: Pay's list is by merchant, not by store. */
async function requireAllStores(merchantId: string, membershipId: string | null) {
  if ((await accessibleStoreIds(getDb(), merchantId, membershipId)) !== null) {
    throw new PaymentProviderError("Hanya akun dengan akses ke semua toko yang bisa mengurus refund.", false, { status: 403, code: "forbidden", message: "Hanya akun dengan akses ke semua toko yang bisa mengurus refund." });
  }
}

/** "Ajukan refund" on a paid payment. The idempotency key comes from the open dialog, so a double tap is one refund. */
export async function requestPayRefundAction(slug: string, paymentId: string, _state: ActionState, formData: FormData): Promise<ActionState> {
  const amount = parseRefundAmount(String(formData.get("amount") ?? ""));
  const reason = String(formData.get("reason") ?? "");
  const key = String(formData.get("key") ?? "");
  if (amount === null) return { error: "Isi jumlah refund dengan angka rupiah, minimal Rp1." };
  if (!(REFUND_REASONS as readonly string[]).includes(reason)) return { error: "Pilih alasan refund." };
  if (!/^[0-9a-f-]{36}$/.test(key) || !/^[0-9a-f-]{36}$/.test(paymentId)) return { error: "Pembayaran tidak ditemukan." };
  return run("pay_refund_requested", slug, "payment.config", async (pay, merchantId, membershipId) => {
    await requireAllStores(merchantId, membershipId);
    await pay.requestRefund(paymentId, { amount, reason }, key);
  });
}

/** "Tandai selesai" on a manual refund: the money went back outside Servana. The note is a reference, never an account number. */
export async function completePayRefundAction(slug: string, refundId: string, _state: ActionState, formData: FormData): Promise<ActionState> {
  const note = String(formData.get("note") ?? "").trim();
  const key = String(formData.get("key") ?? "");
  const problem = noteProblem(note);
  if (problem) return { error: problem, field: "note" };
  if (!/^[0-9a-f-]{36}$/.test(key) || !/^[0-9a-f-]{36}$/.test(refundId)) return { error: "Refund tidak ditemukan." };
  return run("pay_refund_completed", slug, "payment.config", async (pay, merchantId, membershipId, staffName) => {
    await requireAllStores(merchantId, membershipId);
    await pay.completeRefund(refundId, { note, actorName: staffName }, key);
  });
}
