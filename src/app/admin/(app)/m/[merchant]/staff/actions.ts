"use server";

import { revalidatePath } from "next/cache";
import type { ActionState } from "@/components/admin/action-state";
import type { InviteLinkState } from "@/components/admin/InviteLink";
import { hasPermission } from "@/server/auth/policy";
import { requireMerchant, type MerchantContext } from "@/server/auth/session";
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
      phone: field(formData, "phone") || undefined,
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
