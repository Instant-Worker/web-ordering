"use server";

import { revalidatePath } from "next/cache";
import { hasPermission } from "@/server/auth/policy";
import { requireMerchant } from "@/server/auth/session";
import { loadMenuIndex } from "@/server/crm-bridge";
import { voucherDeniedNote } from "@/lib/crm/group-name";
import { crmDb } from "@/server/crm/db";
import { CrmError } from "@/server/crm/errors";
import { GIVE_CHOICES, giveVoucher, type GiveChoice } from "@/server/crm/give-voucher";
import { voidVoucher } from "@/server/crm/vouchers";
import { getDb } from "@/server/db/client";
import { trackStaffAction, trackStaffActionDenied, trackStaffActionRejected } from "@/server/telemetry/staff";
import { crmStoreScope } from "./_lib/access";
import type { ReadyResult } from "./suggestion-actions";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * "Beri voucher" on the customer page (#400 unit 9, design crm-3): three taps, a one-off voucher made
 * on the spot. A double tap returns the first voucher (see `giveVoucher`).
 */
export async function giveVoucherNow(
  slug: string,
  customerId: string,
  input: { choice: string; dishId: string | null },
): Promise<ReadyResult<{ voucherId: string; name: string; code: string }>> {
  const context = await requireMerchant(slug);
  const { access } = context;
  const merchantId = access.merchantId;
  if (!hasPermission(access, "crm.write")) {
    trackStaffActionDenied("voucher_issued", context);
    return { ok: false, error: voucherDeniedNote(access.roleName) };
  }
  if (!UUID.test(String(customerId ?? ""))) return { ok: false, error: "Pelanggan tidak ditemukan." };
  const choice = String(input?.choice ?? "") as GiveChoice;
  const dishId = input?.dishId ? String(input.dishId) : null;
  if (!GIVE_CHOICES.includes(choice) || (dishId !== null && !UUID.test(dishId))) return { ok: false, error: "Pilih voucher yang diberikan." };
  const db = getDb();
  let given: { voucherId: string; name: string; code: string };
  try {
    const [scope, menu] = await Promise.all([crmStoreScope(merchantId, access.membershipId), loadMenuIndex(db, merchantId)]);
    const result = await giveVoucher(
      crmDb(db),
      merchantId,
      { customerId, choice, dishId, issuedBy: access.membershipId, scope },
      { dishIds: new Set(menu.dishes.map((d) => d.id)), dishNames: new Map(menu.dishes.map((d) => [d.id, d.name])) },
    );
    given = { voucherId: result.voucherId, name: result.name, code: result.code };
  } catch (error) {
    if (error instanceof CrmError) {
      trackStaffActionRejected("voucher_issued", context, "rule");
      return { ok: false, error: error.message };
    }
    throw error;
  }
  trackStaffAction("crm", "voucher_issued", context);
  revalidatePath(`/admin/m/${slug}/crm/customers/${customerId}`);
  return { ok: true, ...given };
}

/** "Batalkan" on the toast after "Beri voucher": voids the voucher just given. */
export async function cancelGivenVoucher(slug: string, customerId: string, voucherId: string): Promise<ReadyResult> {
  const context = await requireMerchant(slug);
  const { access } = context;
  const merchantId = access.merchantId;
  if (!hasPermission(access, "crm.write")) {
    trackStaffActionDenied("voucher_voided", context);
    return { ok: false, error: voucherDeniedNote(access.roleName) };
  }
  if (!UUID.test(String(voucherId ?? "")) || !UUID.test(String(customerId ?? ""))) return { ok: false, error: "Voucher tidak ditemukan." };
  try {
    await voidVoucher(crmDb(getDb()), merchantId, voucherId, await crmStoreScope(merchantId, access.membershipId));
  } catch (error) {
    if (error instanceof CrmError) {
      trackStaffActionRejected("voucher_voided", context, "rule");
      return { ok: false, error: error.message };
    }
    throw error;
  }
  trackStaffAction("crm", "voucher_voided", context);
  revalidatePath(`/admin/m/${slug}/crm/customers/${customerId}`);
  return { ok: true };
}
