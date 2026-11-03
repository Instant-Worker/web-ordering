"use server";

import { randomUUID } from "node:crypto";
import { revalidatePath } from "next/cache";
import type { ActionState } from "@/components/admin/action-state";
import type { InviteLinkState } from "@/components/admin/InviteLink";
import { hasPermission } from "@/server/auth/policy";
import { requireMerchant, type MerchantContext } from "@/server/auth/session";
import { configuredSender } from "@/server/crm/providers";
import { emailPublicBaseUrl } from "@/server/crm/email-envelope";
import { getDb } from "@/server/db/client";
import type { Actor } from "@/server/menu/service";
import {
  StaffError,
  clearMemberPin,
  createInvite,
  createRole,
  deleteRole,
  parseInviteInput,
  parseRoleInput,
  renewInvite,
  revokeInvite,
  setMemberActive,
  updateMember,
  updateRole,
} from "@/server/staff/staff";
import type { StudioAction } from "@/lib/telemetry/events";
import { trackStaffAction, trackStaffActionDenied, trackStaffActionRejected } from "@/server/telemetry/staff";

const field = (formData: FormData, name: string) => String(formData.get(name) ?? "");
const all = (formData: FormData, name: string) => formData.getAll(name).map(String);

async function actorFor(action: StudioAction, slug: string): Promise<{ actor: Actor; context: MerchantContext } | null> {
  const context = await requireMerchant(slug);
  const { access } = context;
  if (!hasPermission(access, "staff.manage")) {
    trackStaffActionDenied(action, context);
    return null;
  }
  return { actor: { merchantId: access.merchantId, membershipId: access.membershipId }, context };
}

/** One staff change: checks the permission and turns a refusal into a message on the form. */
async function run(action: StudioAction, slug: string, change: (actor: Actor) => Promise<unknown>): Promise<ActionState> {
  const staff = await actorFor(action, slug);
  if (!staff) return { error: "Akun Anda tidak punya izin untuk perubahan ini." };
  try {
    await change(staff.actor);
  } catch (error) {
    if (error instanceof StaffError) {
      trackStaffActionRejected(action, staff.context, "rule");
      return { error: error.message };
    }
    throw error;
  }
  trackStaffAction("studio", action, staff.context);
  revalidatePath(`/admin/m/${slug}/staff`, "layout");
  return { saved: Date.now() };
}

/**
 * Mails the invite link. A transactional email through the app's own sender, not a CRM campaign: no promo
 * consent and no crm_* rows. Best effort: without a sender, or when the provider fails, the link is still
 * shown in Studio, so the inviter can pass it on (#630).
 */
async function emailInvite(email: string, path: string, expiresAt: Date): Promise<void> {
  const sender = configuredSender();
  if (!sender?.channels.includes("email")) return;
  const link = `${emailPublicBaseUrl() ?? ""}${path}`;
  const until = expiresAt.toLocaleDateString("id-ID", { day: "numeric", month: "long", year: "numeric", timeZone: "Asia/Jakarta" });
  try {
    await sender.send({
      id: randomUUID(),
      channel: "email",
      to: email.trim().toLowerCase(),
      subject: "Undangan bergabung di Servana Studio",
      body: `Kamu diundang bergabung sebagai staf. Buka tautan ini untuk membuat kata sandi dan masuk:\n\n${link}\n\nTautan berlaku sampai ${until} dan hanya bisa dipakai sekali. Kalau kamu tidak merasa diundang, abaikan email ini.`,
      purpose: "transactional",
    });
  } catch {
    // The link stays visible in Studio.
  }
}

/** Invite changes that hand back a link, shown once. */
async function runLink(
  action: StudioAction,
  slug: string,
  email: string,
  change: (actor: Actor) => Promise<{ token: string; expiresAt: Date }>,
): Promise<InviteLinkState> {
  const staff = await actorFor(action, slug);
  if (!staff) return { error: "Akun Anda tidak punya izin untuk perubahan ini." };
  try {
    const { token, expiresAt } = await change(staff.actor);
    trackStaffAction("studio", action, staff.context);
    revalidatePath(`/admin/m/${slug}/staff`, "layout");
    await emailInvite(email, `/admin/invite/${token}`, expiresAt);
    return { link: { path: `/admin/invite/${token}`, email, expiresAt: expiresAt.toISOString() }, saved: Date.now() };
  } catch (error) {
    if (error instanceof StaffError) {
      trackStaffActionRejected(action, staff.context, "rule");
      return { error: error.message };
    }
    throw error;
  }
}

export async function inviteAction(slug: string, _state: InviteLinkState, formData: FormData): Promise<InviteLinkState> {
  let input;
  try {
    input = parseInviteInput({
      email: field(formData, "email"),
      fullName: field(formData, "fullName"),
      roleId: field(formData, "roleId"),
      allStores: formData.get("allStores") === "on",
      storeIds: all(formData, "storeIds"),
    });
  } catch (error) {
    if (error instanceof StaffError) return { error: error.message };
    throw error;
  }
  return runLink("staff_invited", slug, input.email, (actor) => createInvite(getDb(), actor, input));
}

export async function renewInviteAction(slug: string, _state: InviteLinkState, formData: FormData): Promise<InviteLinkState> {
  return runLink("staff_invite_renewed", slug, field(formData, "email"), (actor) => renewInvite(getDb(), actor, field(formData, "inviteId")));
}

export async function revokeInviteAction(slug: string, _state: ActionState, formData: FormData): Promise<ActionState> {
  return run("staff_invite_revoked", slug, (actor) => revokeInvite(getDb(), actor, field(formData, "inviteId")));
}

export async function updateMemberAction(slug: string, _state: ActionState, formData: FormData): Promise<ActionState> {
  return run("staff_member_updated", slug, (actor) =>
    updateMember(getDb(), actor, field(formData, "membershipId"), {
      roleId: field(formData, "roleId"),
      storeIds: formData.get("allStores") === "on" ? null : all(formData, "storeIds"),
      phone: field(formData, "phone"),
    }),
  );
}

export async function memberActiveAction(slug: string, _state: ActionState, formData: FormData): Promise<ActionState> {
  return run("staff_member_active_changed", slug, (actor) => setMemberActive(getDb(), actor, field(formData, "membershipId"), field(formData, "active") === "true"));
}

export async function clearPinAction(slug: string, _state: ActionState, formData: FormData): Promise<ActionState> {
  return run("staff_pin_cleared", slug, (actor) => clearMemberPin(getDb(), actor, field(formData, "membershipId")));
}

function readRole(formData: FormData) {
  return parseRoleInput({
    name: field(formData, "name"),
    description: field(formData, "description"),
    permissions: all(formData, "permissions"),
  });
}

export async function createRoleAction(slug: string, _state: ActionState, formData: FormData): Promise<ActionState> {
  return run("role_created", slug, (actor) => createRole(getDb(), actor, readRole(formData)));
}

export async function updateRoleAction(slug: string, _state: ActionState, formData: FormData): Promise<ActionState> {
  return run("role_updated", slug, (actor) => updateRole(getDb(), actor, field(formData, "roleId"), readRole(formData)));
}

export async function deleteRoleAction(slug: string, _state: ActionState, formData: FormData): Promise<ActionState> {
  return run("role_deleted", slug, (actor) => deleteRole(getDb(), actor, field(formData, "roleId")));
}
