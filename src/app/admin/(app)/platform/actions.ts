"use server";

import { revalidatePath } from "next/cache";
import type { ActionState } from "@/components/admin/action-state";
import type { InviteLinkState } from "@/components/admin/InviteLink";
import { hasPlatformPermission, type PlatformPermission } from "@/server/auth/platform-roles";
import { requirePlatformAdmin } from "@/server/auth/session";
import { getDb } from "@/server/db/client";
import { ACTION_PERMISSION } from "@/server/platform/action-permissions";
import type { PlatformAction } from "@/server/platform/audit";
import {
  PlatformError,
  createMerchantForClient,
  createPlatformStore,
  inviteOwner,
  parseNewMerchant,
  parsePlatformStore,
  renameMerchant,
  setMerchantStatus,
  setPlatformStoreActive,
  setPlatformAgentSwitch, setPlatformStorePlan,
  type MerchantStatus,
} from "@/server/platform/merchants";
import {
  createPasswordResetLink,
  invitePlatformAdmin,
  parsePlatformInvite,
  parsePlatformRole,
  revokePlatformAdmin,
  revokePlatformAdminInvite,
  revokeUserSessions,
  setPlatformRole,
  setUserDisabled,
} from "@/server/platform/people";
import { cancelCommission, decideCommission, parseProposal, proposeCommission } from "@/server/platform/commission";
import { draftInvoice, moveInvoice, parseMonth } from "@/server/platform/statements";
import { SettingError, changeSetting, isCommissionSetting, isRiskySetting, isSettingKey, listSettings, parseSettingValue, type PlatformSettingKey } from "@/server/platform/settings";
import { QuotaResetError, parseQuota, resetAiQuota } from "@/server/order/wa/quota-status";
import { adjustWebQuota, parseReason } from "@/server/robot/web-quota";
import { trackServer } from "@/server/telemetry/posthog";

/*
 * Platform console actions (ADR-033). Each one checks for a platform admin itself: a server action is a
 * public endpoint, so the page having checked is not enough.
 */

const field = (formData: FormData, name: string) => String(formData.get(name) ?? "");

type Change<T> = (adminId: string) => Promise<T>;

/** Runs one platform change and turns a refusal into a message on the form. */
async function platformChange<T>(action: PlatformAction, change: Change<T>): Promise<{ ok: true; value: T } | { ok: false; error: string }> {
  const admin = await requirePlatformAdmin();
  // The role decides, on the server, whatever the page showed (ADR-114).
  if (!hasPlatformPermission(admin.platformRole, ACTION_PERMISSION[action])) {
    trackServer("studio.platform_action_rejected", { action }, { distinctId: admin.userId });
    return { ok: false, error: "Peran Anda tidak boleh melakukan ini." };
  }
  try {
    const value = await change(admin.userId);
    trackServer("studio.platform_action", { action }, { distinctId: admin.userId });
    revalidatePath("/admin", "layout");
    return { ok: true, value };
  } catch (error) {
    if (error instanceof PlatformError || error instanceof SettingError) {
      trackServer("studio.platform_action_rejected", { action }, { distinctId: admin.userId });
      return { ok: false, error: error.message };
    }
    throw error;
  }
}

async function platformForm(action: PlatformAction, change: Change<unknown>): Promise<ActionState> {
  const result = await platformChange(action, change);
  return result.ok ? { saved: Date.now() } : { error: result.error };
}

function linkState(result: { ok: true; value: { path: string; email: string; expiresAt: Date; next?: InviteLinkState["next"] } } | { ok: false; error: string }): InviteLinkState {
  if (!result.ok) return { error: result.error };
  const { path, email, expiresAt, next } = result.value;
  return { link: { path, email, expiresAt: expiresAt.toISOString() }, next, saved: Date.now() };
}

// ---------------------------------------------------------------- merchants

export async function createMerchantAction(_state: InviteLinkState, formData: FormData): Promise<InviteLinkState> {
  return linkState(
    await platformChange("merchant_created", async (adminId) => {
      const input = parseNewMerchant({
        name: field(formData, "name"),
        slug: field(formData, "slug"),
        storeName: field(formData, "storeName"),
        storeCode: field(formData, "storeCode"),
        ownerEmail: field(formData, "ownerEmail"),
        ownerName: field(formData, "ownerName"),
      });
      const created = await createMerchantForClient(getDb(), adminId, input);
      return {
        path: `/admin/invite/${created.ownerLink.token}`,
        email: input.ownerEmail,
        expiresAt: created.ownerLink.expiresAt,
        next: { href: `/admin/platform/merchants/${created.slug}`, label: `Buka ${input.name}` },
      };
    }),
  );
}

export async function renameMerchantAction(merchantId: string, _state: ActionState, formData: FormData): Promise<ActionState> {
  return platformForm("merchant_updated", (adminId) => renameMerchant(getDb(), adminId, merchantId, field(formData, "name")));
}

export async function merchantStatusAction(merchantId: string, _state: ActionState, formData: FormData): Promise<ActionState> {
  return platformForm("merchant_status_changed", (adminId) =>
    setMerchantStatus(getDb(), adminId, merchantId, field(formData, "status") as MerchantStatus, field(formData, "reason")),
  );
}

export async function inviteOwnerAction(merchantId: string, _state: InviteLinkState, formData: FormData): Promise<InviteLinkState> {
  return linkState(
    await platformChange("owner_invited", async (adminId) => {
      const email = field(formData, "email");
      const link = await inviteOwner(getDb(), adminId, merchantId, { email, fullName: field(formData, "fullName") });
      return { path: `/admin/invite/${link.token}`, email: email.trim().toLowerCase(), expiresAt: link.expiresAt };
    }),
  );
}

// ---------------------------------------------------------------- stores

export async function createStoreAction(merchantId: string, _state: ActionState, formData: FormData): Promise<ActionState> {
  return platformForm("store_created", (adminId) =>
    createPlatformStore(
      getDb(),
      adminId,
      merchantId,
      parsePlatformStore({
        name: field(formData, "name"),
        code: field(formData, "code"),
        address: field(formData, "address"),
        phone: field(formData, "phone"),
        timezone: field(formData, "timezone"),
      }),
    ),
  );
}

export async function agentSwitchAction(merchantId: string, enabled: boolean): Promise<ActionState> {
  return platformForm("agent_admin_switched", (adminId) => setPlatformAgentSwitch(getDb(), adminId, merchantId, enabled));
}

export async function storePlanAction(merchantId: string, storeId: string, plan: string): Promise<ActionState> {
  return platformForm("store_plan_changed", (adminId) => setPlatformStorePlan(getDb(), adminId, merchantId, storeId, plan));
}

export async function storeActiveAction(merchantId: string, storeId: string, active: boolean): Promise<ActionState> {
  return platformForm("store_active_changed", (adminId) => setPlatformStoreActive(getDb(), adminId, merchantId, storeId, active));
}

// ---------------------------------------------------------------- platform admins

export async function invitePlatformAdminAction(_state: InviteLinkState, formData: FormData): Promise<InviteLinkState> {
  return linkState(
    await platformChange("platform_admin_invited", async (adminId) => {
      const input = parsePlatformInvite({ email: field(formData, "email"), fullName: field(formData, "fullName"), role: field(formData, "role") });
      const link = await invitePlatformAdmin(getDb(), adminId, input);
      return { path: `/admin/platform-invite/${link.token}`, email: input.email, expiresAt: link.expiresAt };
    }),
  );
}

export async function revokePlatformInviteAction(inviteId: string): Promise<ActionState> {
  return platformForm("platform_admin_invite_revoked", (adminId) => revokePlatformAdminInvite(getDb(), adminId, inviteId));
}

export async function setPlatformRoleAction(userId: string, _state: ActionState, formData: FormData): Promise<ActionState> {
  return platformForm("platform_role_changed", async (adminId) => setPlatformRole(getDb(), adminId, userId, parsePlatformRole(field(formData, "role"))));
}

/**
 * Saves the Konfigurasi form (#1541): every field that differs from what is in force is changed, or the one the reset button names goes
 * back to its default. Everything is checked before anything is written. Commission needs the right to approve rates, a kill switch the
 * owner, and a kill switch also a reason.
 */
export async function platformConfigAction(_state: ActionState, formData: FormData): Promise<ActionState> {
  return platformForm("platform_setting_changed", async (adminId) => {
    const admin = await requirePlatformAdmin();
    const can = (permission: PlatformPermission) => hasPlatformPermission(admin.platformRole, permission);
    const reset = field(formData, "reset");
    const jobs: { key: PlatformSettingKey; value: number | null; reason: string; rank: number }[] = [];
    for (const setting of await listSettings(getDb())) {
      const raw = formData.get(`v.${setting.key}`);
      const resetting = reset === setting.key;
      if (!resetting && (raw === null || String(raw).trim() === (setting.switch ? String(setting.value) : setting.shown))) continue;
      if (isCommissionSetting(setting.key) ? !can("platform.finance.approve") : isRiskySetting(setting.key) ? !can("platform.roles.manage") : false) {
        throw new SettingError(isCommissionSetting(setting.key) ? "Komisi hanya bisa diubah oleh owner." : "Saklar ini hanya bisa diubah oleh owner.");
      }
      if (isRiskySetting(setting.key) && !field(formData, `r.${setting.key}`).trim()) throw new SettingError(`${setting.label}: tulis alasannya dulu.`);
      const value = resetting ? null : parseSettingValue(setting.key, raw);
      // The default rate may not pass the cap, so a form that moves both goes in an order that stays valid: a higher cap and a lower default first.
      const delta = (value ?? setting.default) - setting.value;
      const rank = (setting.key === "commission_cap_bps" && delta > 0) || (setting.key === "commission_default_bps" && delta < 0) ? 0 : 1;
      jobs.push({ key: setting.key, value, reason: field(formData, `r.${setting.key}`), rank });
    }
    if (reset && !isSettingKey(reset)) throw new SettingError("Pengaturan tidak dikenal.");
    if (jobs.length === 0) throw new SettingError("Belum ada yang berubah.");
    for (const job of jobs.sort((a, b) => a.rank - b.rank)) await changeSetting(getDb(), adminId, job.key, job.value, job.reason);
  });
}

// ---------------------------------------------------------------- commission (ADM-02)

export async function proposeCommissionAction(merchantId: string, _state: ActionState, formData: FormData): Promise<ActionState> {
  return platformForm("commission_proposed", (adminId) =>
    proposeCommission(getDb(), adminId, merchantId, parseProposal({ rate: field(formData, "rate"), effectiveFrom: field(formData, "effectiveFrom"), note: field(formData, "note") })),
  );
}

export async function decideCommissionAction(agreementId: string, _state: ActionState, formData: FormData): Promise<ActionState> {
  const approve = field(formData, "intent") === "approve";
  return platformForm(approve ? "commission_approved" : "commission_rejected", async (adminId) => {
    const admin = await requirePlatformAdmin();
    await decideCommission(getDb(), adminId, agreementId, approve ? "approved" : "rejected", field(formData, "decisionNote").trim().slice(0, 500) || null, new Date(), admin.platformRole === "owner");
  });
}

export async function cancelCommissionAction(agreementId: string): Promise<ActionState> {
  return platformForm("commission_cancelled", (adminId) => cancelCommission(getDb(), adminId, agreementId));
}

// ---------------------------------------------------------------- finance (ADM-05)

export async function draftInvoiceAction(merchantId: string, month: string): Promise<ActionState> {
  const valid = parseMonth(month);
  if (!valid) return { error: "Bulan tidak valid." };
  return platformForm("invoice_drafted", (adminId) => draftInvoice(getDb(), adminId, merchantId, valid));
}

export async function invoiceStepAction(invoiceId: string, step: "issue" | "pay" | "void"): Promise<ActionState> {
  const action = { issue: "invoice_issued", pay: "invoice_paid", void: "invoice_voided" } as const;
  if (!(step in action)) return { error: "Langkah tidak dikenal." };
  return platformForm(action[step], (adminId) => moveInvoice(getDb(), adminId, invoiceId, step));
}

export async function revokePlatformAdminAction(userId: string): Promise<ActionState> {
  return platformForm("platform_admin_revoked", (adminId) => revokePlatformAdmin(getDb(), adminId, userId));
}

// ---------------------------------------------------------------- people

export async function userDisabledAction(userId: string, disabled: boolean): Promise<ActionState> {
  return platformForm(disabled ? "user_disabled" : "user_enabled", (adminId) => setUserDisabled(getDb(), adminId, userId, disabled));
}

export async function revokeSessionsAction(userId: string): Promise<ActionState> {
  return platformForm("user_sessions_revoked", (adminId) => revokeUserSessions(getDb(), adminId, userId));
}

export async function passwordResetAction(userId: string): Promise<InviteLinkState> {
  return linkState(
    await platformChange("password_reset_link_created", async (adminId) => {
      const link = await createPasswordResetLink(getDb(), adminId, userId);
      return { path: `/admin/reset/${link.token}`, email: link.email, expiresAt: link.expiresAt };
    }),
  );
}


// ---------------------------------------------------------------- order WhatsApp quota

/** Servana admin only (requirePlatformAdmin in platformChange); a merchant permission never reaches this. */
export async function resetWaAiQuotaAction(merchantId: string, _state: ActionState, formData: FormData): Promise<ActionState> {
  try {
    return await platformForm("wa_ai_quota_reset", async (adminId) => {
      await resetAiQuota(getDb(), adminId, merchantId, parseQuota(formData.get("quota")));
    });
  } catch (error) {
    if (error instanceof QuotaResetError) return { error: error.message, field: error.field };
    throw error;
  }
}

/** Raises or resets the merchant's web pool (ROB-01e), with a reason kept in the audit row. Servana admin only. */
export async function adjustWebAiQuotaAction(merchantId: string, _state: ActionState, formData: FormData): Promise<ActionState> {
  let reason: string;
  try {
    reason = parseReason(formData.get("reason"));
  } catch (error) {
    if (error instanceof QuotaResetError) return { error: error.message, field: error.field };
    throw error;
  }
  try {
    return await platformForm("web_ai_quota_adjusted", async (adminId) => {
      await adjustWebQuota(getDb(), adminId, merchantId, { quota: parseQuota(formData.get("quota")), resetUsed: formData.get("resetUsed") === "on", reason });
    });
  } catch (error) {
    if (error instanceof QuotaResetError) return { error: error.message, field: error.field };
    throw error;
  }
}
