"use server";

import { revalidatePath } from "next/cache";
import type { ActionState } from "@/components/admin/action-state";
import { hasPermission } from "@/server/auth/policy";
import { requireMerchant } from "@/server/auth/session";
import { getDb } from "@/server/db/client";
import type { Actor } from "@/server/menu/service";
import { TagError, createTag, deleteTag, moveTag, parseTagInput, setDishTags, updateTag, type TagInput } from "@/server/menu/tags";
import { isUuid } from "@/server/menu/validation";
import { trackStaffAction, trackStaffActionDenied, trackStaffActionRejected } from "@/server/telemetry/staff";
import type { StudioAction } from "@/lib/telemetry/events";

const field = (formData: FormData, name: string) => String(formData.get(name) ?? "");

class InputError extends Error {}

async function run(action: StudioAction, slug: string, change: (actor: Actor) => Promise<unknown>): Promise<ActionState> {
  const context = await requireMerchant(slug);
  const { access } = context;
  if (!hasPermission(access, "menu.write")) {
    trackStaffActionDenied(action, context);
    return { error: "Akun Anda tidak punya izin mengubah menu." };
  }
  try {
    await change({ merchantId: access.merchantId, membershipId: access.membershipId });
  } catch (error) {
    if (error instanceof TagError || error instanceof InputError) {
      trackStaffActionRejected(action, context, error instanceof TagError ? "rule" : "input");
      return { error: error.message };
    }
    throw error;
  }
  trackStaffAction("studio", action, context);
  revalidatePath(`/admin/m/${slug}/menu`, "layout");
  return { saved: Date.now() };
}

function tagId(formData: FormData): string {
  const value = field(formData, "tagId");
  if (!isUuid(value)) throw new InputError("Label tidak ditemukan. Muat ulang halaman.");
  return value;
}

function tagInput(formData: FormData): TagInput {
  const parsed = parseTagInput({ name: field(formData, "name"), nameEn: field(formData, "nameEn"), color: field(formData, "color") });
  if (!parsed.ok) throw new InputError(parsed.error);
  return parsed.value;
}

export async function createTagAction(slug: string, _prev: ActionState, formData: FormData) {
  return run("menu_tag_created", slug, (actor) => createTag(getDb(), actor, tagInput(formData)));
}

export async function updateTagAction(slug: string, _prev: ActionState, formData: FormData) {
  return run("menu_tag_updated", slug, (actor) => updateTag(getDb(), actor, tagId(formData), tagInput(formData)));
}

export async function moveTagAction(slug: string, _prev: ActionState, formData: FormData) {
  return run("menu_tag_moved", slug, (actor) =>
    moveTag(getDb(), actor, tagId(formData), field(formData, "direction") === "up" ? "up" : "down"),
  );
}

export async function deleteTagAction(slug: string, _prev: ActionState, formData: FormData) {
  return run("menu_tag_deleted", slug, (actor) => deleteTag(getDb(), actor, tagId(formData)));
}

export async function saveDishTagsAction(slug: string, dishId: string, _prev: ActionState, formData: FormData) {
  return run("dish_tags_saved", slug, (actor) => setDishTags(getDb(), actor, dishId, formData.getAll("tagIds").map(String)));
}
