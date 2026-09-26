"use server";

import { revalidatePath } from "next/cache";
import type { ActionState } from "@/components/admin/action-state";
import type { InviteLinkState } from "@/components/admin/InviteLink";
import { hasPermission } from "@/server/auth/policy";
import { requireMerchant } from "@/server/auth/session";
import { getDb } from "@/server/db/client";
import type { Actor } from "@/server/menu/service";
import {
  StaffError,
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

const field = (formData: FormData, name: string) => String(formData.get(name) ?? "");
const all = (formData: FormData, name: string) => formData.getAll(name).map(String);

async function actorFor(slug: string): Promise<Actor | null> {
  const { access } = await requireMerchant(slug);
  if (!hasPermission(access, "staff.manage")) return null;
  return { merchantId: access.merchantId, membershipId: access.membershipId };
}

/** One staff change: checks the permission and turns a refusal into a message on the form. */
async function run(slug: string, change: (actor: Actor) => Promise<unknown>): Promise<ActionState> {
  const actor = await actorFor(slug);
  if (!actor) return { error: "Akun Anda tidak punya izin untuk perubahan ini." };
  try {
    await change(actor);
  } catch (error) {
    if (error instanceof StaffError) return { error: error.message };
    throw error;
  }
  revalidatePath(`/admin/m/${slug}/staff`, "layout");
  return { saved: Date.now() };
}

/** Invite changes that hand back a link, shown once. */
async function runLink(
  slug: string,
  email: string,
  change: (actor: Actor) => Promise<{ token: string; expiresAt: Date }>,
): Promise<InviteLinkState> {
  const actor = await actorFor(slug);
  if (!actor) return { error: "Akun Anda tidak punya izin untuk perubahan ini." };
  try {
    const { token, expiresAt } = await change(actor);
    revalidatePath(`/admin/m/${slug}/staff`, "layout");
    return { link: { path: `/admin/invite/${token}`, email, expiresAt: expiresAt.toISOString() }, saved: Date.now() };
  } catch (error) {
    if (error instanceof StaffError) return { error: error.message };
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
  return runLink(slug, input.email, (actor) => createInvite(getDb(), actor, input));
}

export async function renewInviteAction(slug: string, _state: InviteLinkState, formData: FormData): Promise<InviteLinkState> {
  return runLink(slug, field(formData, "email"), (actor) => renewInvite(getDb(), actor, field(formData, "inviteId")));
}

export async function revokeInviteAction(slug: string, _state: ActionState, formData: FormData): Promise<ActionState> {
  return run(slug, (actor) => revokeInvite(getDb(), actor, field(formData, "inviteId")));
}

export async function updateMemberAction(slug: string, _state: ActionState, formData: FormData): Promise<ActionState> {
  return run(slug, (actor) =>
    updateMember(getDb(), actor, field(formData, "membershipId"), {
      roleId: field(formData, "roleId"),
      storeIds: formData.get("allStores") === "on" ? null : all(formData, "storeIds"),
    }),
  );
}

export async function memberActiveAction(slug: string, _state: ActionState, formData: FormData): Promise<ActionState> {
  return run(slug, (actor) => setMemberActive(getDb(), actor, field(formData, "membershipId"), field(formData, "active") === "true"));
}

function readRole(formData: FormData) {
  return parseRoleInput({
    name: field(formData, "name"),
    description: field(formData, "description"),
    permissions: all(formData, "permissions"),
  });
}

export async function createRoleAction(slug: string, _state: ActionState, formData: FormData): Promise<ActionState> {
  return run(slug, (actor) => createRole(getDb(), actor, readRole(formData)));
}

export async function updateRoleAction(slug: string, _state: ActionState, formData: FormData): Promise<ActionState> {
  return run(slug, (actor) => updateRole(getDb(), actor, field(formData, "roleId"), readRole(formData)));
}

export async function deleteRoleAction(slug: string, _state: ActionState, formData: FormData): Promise<ActionState> {
  return run(slug, (actor) => deleteRole(getDb(), actor, field(formData, "roleId")));
}
