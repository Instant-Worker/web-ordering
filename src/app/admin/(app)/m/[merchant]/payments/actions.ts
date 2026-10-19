"use server";

import { revalidatePath } from "next/cache";
import type { ActionState } from "@/components/admin/action-state";
import { hasPermission } from "@/server/auth/policy";
import { requireMerchant } from "@/server/auth/session";
import { getDb } from "@/server/db/client";
import { isUuid } from "@/server/menu/validation";
import { saveMidtransAccount, type GatewayActor } from "@/server/payments/gateway";
import { EdcTerminalError, saveEdcTerminal } from "@/server/payments/edc-terminals";
import { markRefunded } from "@/server/payments/refunds";
import {
  FEE_FIXED_MAX,
  PaymentConfigError,
  parseRupiahAmount,
  saveMerchantMethods,
  saveStoreMethods,
  type StoreMethod,
} from "@/server/payments/methods";
import { StoreAccessError } from "@/server/stores/access";
import { METHOD_ORDER_MAX, PaymentOrderError, saveChannelMethodOrder } from "@/server/stores/payment-order";
import { OWN_CHANNELS, type OwnChannel } from "@/server/stores/config";
import { trackStaffAction, trackStaffActionDenied, trackStaffActionRejected } from "@/server/telemetry/staff";
import type { StudioAction } from "@/lib/telemetry/events";

const field = (formData: FormData, name: string) => String(formData.get(name) ?? "");

async function run(action: StudioAction, slug: string, change: (actor: GatewayActor) => Promise<void>, permission = "payment.config"): Promise<ActionState> {
  const context = await requireMerchant(slug);
  const { access } = context;
  if (!hasPermission(access, "payment.config")) {
    trackStaffActionDenied(action, context);
    return { error: "Akun Anda tidak punya izin mengatur pembayaran." };
  }
  if (!hasPermission(access, permission)) {
    trackStaffActionDenied(action, context);
    return { error: "Akun Anda tidak punya izin mengatur koneksi payment gateway." };
  }
  try {
    const actor: GatewayActor = { merchantId: access.merchantId, membershipId: access.membershipId, permissions: access.permissions };
    await change(actor);
  } catch (error) {
    if (error instanceof PaymentConfigError || error instanceof PaymentOrderError || error instanceof EdcTerminalError) {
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

export async function saveMerchantMethodsAction(slug: string, _prev: ActionState, formData: FormData) {
  return run("merchant_payment_methods_saved", slug, (actor) => {
    const codes = formData.getAll("code").map(String);
    const inputs = codes.map((code) => ({
      code,
      isEnabled: formData.get(`enabled:${code}`) === "on",
      feePercent: field(formData, `feePercent:${code}`),
      feeFixed: parseRupiahAmount(field(formData, `feeFixed:${code}`), "Biaya tetap", FEE_FIXED_MAX) ?? 0,
      feeChargedToCustomer: formData.get(`feeCustomer:${code}`) === "on",
    }));
    return saveMerchantMethods(getDb(), actor, inputs);
  });
}

/** Reads the store editor's JSON: null to follow the merchant, or the store's own list in order. */
function readStoreMethods(raw: string): StoreMethod[] | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new PaymentConfigError("Data pembayaran tidak terbaca. Muat ulang halaman.");
  }
  if (parsed === null) return null;
  if (!Array.isArray(parsed) || parsed.length > 30) throw new PaymentConfigError("Data pembayaran tidak terbaca. Muat ulang halaman.");
  return parsed.map((item) => {
    const m = item as Record<string, unknown>;
    if (typeof m.code !== "string" || typeof m.isEnabled !== "boolean") throw new PaymentConfigError("Data pembayaran tidak terbaca.");
    const channels = Array.isArray(m.channels) ? m.channels.map(String) : null;
    if (channels && !channels.every((c) => (OWN_CHANNELS as readonly string[]).includes(c))) throw new PaymentConfigError("Cara pesan tidak dikenal.");
    return {
      code: m.code,
      isEnabled: m.isEnabled,
      channels: channels as OwnChannel[] | null,
      minAmount: parseRupiahAmount(String(m.minAmount ?? ""), "Batas bawah"),
      maxAmount: parseRupiahAmount(String(m.maxAmount ?? ""), "Batas atas"),
    };
  });
}

/** The merchant's Midtrans account. A blank server key keeps the stored one; the key never comes back to the page. */
export async function saveMidtransAccountAction(slug: string, _prev: ActionState, formData: FormData) {
  return run("payment_gateway_saved", slug, (actor) =>
    saveMidtransAccount(getDb(), actor, {
      enabled: formData.get("enabled") === "on",
      environment: field(formData, "environment"),
      clientKey: field(formData, "clientKey"),
      serverKey: field(formData, "serverKey"),
      merchantCode: field(formData, "merchantCode"),
    }),
    "integration.manage",
  );
}

export async function saveStoreMethodsAction(slug: string, _prev: ActionState, formData: FormData) {
  return run("store_payment_methods_saved", slug, (actor) => {
    const storeId = field(formData, "storeId");
    if (!isUuid(storeId)) throw new PaymentConfigError("Toko tidak ditemukan.");
    return saveStoreMethods(getDb(), actor, storeId, readStoreMethods(field(formData, "methods")));
  });
}

/** Reads the order editor's JSON: null for the default order, or method codes in order. */
function readMethodOrder(raw: string): string[] | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new PaymentOrderError("Urutan metode tidak terbaca. Muat ulang halaman.");
  }
  if (parsed === null) return null;
  if (!Array.isArray(parsed) || parsed.length > METHOD_ORDER_MAX || !parsed.every((code) => typeof code === "string" && code.length <= 40)) {
    throw new PaymentOrderError("Urutan metode tidak terbaca. Muat ulang halaman.");
  }
  return parsed;
}

/** The order Servana Order shows payment methods in, for one channel of one store. */
export async function saveMethodOrderAction(slug: string, _prev: ActionState, formData: FormData) {
  return run("store_payment_order_saved", slug, (actor) => {
    const storeId = field(formData, "storeId");
    if (!isUuid(storeId)) throw new PaymentOrderError("Toko tidak ditemukan.");
    const order = formData.get("reset") === "1" ? null : readMethodOrder(field(formData, "order"));
    return saveChannelMethodOrder(getDb(), actor, storeId, field(formData, "channel"), order);
  });
}

/** Staff returned a pending refund in the gateway's dashboard; this only records it (ADR-034). */
export async function markRefundedAction(slug: string, _prev: ActionState, formData: FormData) {
  return run("payment_refund_marked", slug, (actor) =>
    markRefunded(getDb(), actor, { refundId: field(formData, "refundId"), storeId: field(formData, "storeId"), providerRef: field(formData, "providerRef") }),
  );
}

/** Adds or changes one of a store's EDC machines (ADR-055). Leaving the id blank adds a new one. */
export async function saveEdcTerminalAction(slug: string, _prev: ActionState, formData: FormData) {
  return run("store_edc_terminal_saved", slug, (actor) => {
    const storeId = field(formData, "storeId");
    const id = field(formData, "terminalId");
    if (!isUuid(storeId) || (id && !isUuid(id))) throw new EdcTerminalError("Mesin EDC tidak ditemukan.");
    return saveEdcTerminal(getDb(), actor, storeId, {
      ...(id ? { id } : {}),
      bank: field(formData, "bank"),
      name: field(formData, "name"),
      // A new machine is always active; an existing one keeps the switch it shows.
      isActive: !id || formData.get("isActive") === "on",
    }).then(() => undefined);
  });
}
