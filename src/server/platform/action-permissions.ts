import type { PlatformPermission } from "@/server/auth/platform-roles";
import type { PlatformAction } from "./audit";

/**
 * The permission each platform action needs (ADR-114). The record is exhaustive on purpose: adding an
 * action to `PLATFORM_ACTIONS` fails the typecheck until it names who may perform it.
 */
export const ACTION_PERMISSION: Record<PlatformAction, PlatformPermission> = {
  merchant_created: "platform.merchants.manage",
  merchant_updated: "platform.merchants.manage",
  merchant_status_changed: "platform.merchants.manage",
  merchant_opened: "platform.support.enter",
  store_created: "platform.merchants.manage",
  store_active_changed: "platform.merchants.manage",
  store_plan_changed: "platform.merchants.manage",
  agent_admin_switched: "platform.merchants.manage",
  owner_invited: "platform.merchants.manage",
  platform_admin_invited: "platform.roles.manage",
  platform_admin_invite_revoked: "platform.roles.manage",
  platform_admin_granted: "platform.roles.manage",
  platform_admin_revoked: "platform.roles.manage",
  platform_role_changed: "platform.roles.manage",
  user_disabled: "platform.people.manage",
  user_enabled: "platform.people.manage",
  user_sessions_revoked: "platform.people.reset",
  password_reset_link_created: "platform.people.reset",
  password_reset_used: "platform.people.reset",
  password_reset_requested: "platform.people.reset",
  whatsapp_template_set: "platform.settings.manage",
  wa_ai_quota_reset: "platform.settings.manage",
  commission_proposed: "platform.finance.manage",
  commission_approved: "platform.finance.approve",
  commission_rejected: "platform.finance.approve",
  commission_cancelled: "platform.finance.manage",
  invoice_drafted: "platform.finance.manage",
  invoice_issued: "platform.finance.manage",
  invoice_paid: "platform.finance.manage",
  invoice_voided: "platform.finance.manage",
  platform_setting_changed: "platform.settings.manage",
  web_ai_quota_adjusted: "platform.settings.manage",
};
