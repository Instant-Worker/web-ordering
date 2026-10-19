"use server";

import { sql } from "kysely";
import { revalidatePath } from "next/cache";
import { hasPermission } from "@/server/auth/policy";
import { requireMerchant } from "@/server/auth/session";
import { getDb } from "@/server/db/client";
import { SwitchError, switchToPayPerOrder } from "@/server/onboarding/checklist";
import { hideSetupCardAs, showSetupCardAgain } from "@/server/onboarding/profile";
import { createTestPass, deleteMerchantTestOrders } from "@/server/order/test-orders";
import { accessibleStoreIds } from "@/server/stores/access";
import { trackServer } from "@/server/telemetry/posthog";
import { staffActor } from "@/server/telemetry/staff";
import { orderBaseUrl } from "../order-base-url";

export interface SwitchState {
  error?: string;
  done?: number;
}

export interface CardState {
  error?: string;
}

/** Said when the server refuses: the button is not shown to such an account, so this is a stale page (#336). */
const CARD_REFUSED = "Hanya pemilik usaha atau akun yang mengelola semua cabang yang bisa mengubah kartu ini.";

/** "Sembunyikan": the card is the business's, so a store manager is refused on the server (#332). */
export async function hideSetupCardAction(slug: string): Promise<CardState> {
  const { access } = await requireMerchant(slug);
  if (!hasPermission(access, "store.write")) return { error: CARD_REFUSED };
  if (!(await hideSetupCardAs(getDb(), { merchantId: access.merchantId, membershipId: access.membershipId }))) return { error: CARD_REFUSED };
  revalidatePath(`/admin/m/${slug}`);
  return {};
}

/** "Tampilkan lagi" on Ringkasan, with the same rule. */
export async function showSetupCardAction(slug: string): Promise<CardState> {
  const { access } = await requireMerchant(slug);
  if (!hasPermission(access, "store.write")) return { error: CARD_REFUSED };
  if (!(await showSetupCardAgain(getDb(), { merchantId: access.merchantId, membershipId: access.membershipId }))) return { error: CARD_REFUSED };
  revalidatePath(`/admin/m/${slug}`);
  return {};
}

export async function switchToPayPerOrderAction(slug: string): Promise<SwitchState> {
  const { access } = await requireMerchant(slug);
  if (!hasPermission(access, "payment.config") || !hasPermission(access, "store.write")) {
    return { error: "Akun Anda tidak punya izin mengubah cara bayar." };
  }
  try {
    const done = await switchToPayPerOrder(getDb(), { merchantId: access.merchantId, membershipId: access.membershipId });
    revalidatePath(`/admin/m/${slug}`, "layout");
    return { done };
  } catch (error) {
    if (error instanceof SwitchError) return { error: error.message };
    throw error;
  }
}

/**
 * "Coba pesan sebagai tamu" (ADR-058): a test pass for the first store this person manages, and the
 * guest page link that carries it. Orders placed there are test orders: on Counter as UJI, never in the books.
 */
export async function startTestOrderAction(slug: string): Promise<string | null> {
  const context = await requireMerchant(slug);
  const { access } = context;
  if (!hasPermission(access, "store.write")) return null;
  const db = getDb();
  const allowed = await accessibleStoreIds(db, access.merchantId, access.membershipId);
  let query = db
    .selectFrom("stores")
    .select("id")
    .where("merchant_id", "=", access.merchantId)
    .where("deleted_at", "is", null)
    .where("is_active", "=", true)
    .orderBy("created_at")
    .limit(1);
  if (allowed) query = allowed.size ? query.where("id", "in", [...allowed]) : query.where(sql<boolean>`false`);
  const store = await query.executeTakeFirst();
  const base = await orderBaseUrl();
  if (!store || !base) return null;
  const { token } = await createTestPass(db, { merchantId: access.merchantId, storeId: store.id, membershipId: access.membershipId });
  trackServer("studio.test_order_started", { merchant_id: access.merchantId }, staffActor(context));
  // Returned, not redirected: the browser opens it as a full page load, so the guest host sets its cookie.
  return `${base.replace(/\/+$/, "")}/order/${encodeURIComponent(slug)}/uji?k=${encodeURIComponent(token)}`;
}

/** "Hapus pesanan uji": every test order in the stores this person manages. */
export async function deleteTestOrdersAction(slug: string): Promise<void> {
  const { access } = await requireMerchant(slug);
  if (!hasPermission(access, "store.write")) return;
  const db = getDb();
  const allowed = await accessibleStoreIds(db, access.merchantId, access.membershipId);
  await deleteMerchantTestOrders(db, access.merchantId, allowed ? [...allowed] : null);
  revalidatePath(`/admin/m/${slug}`);
}
