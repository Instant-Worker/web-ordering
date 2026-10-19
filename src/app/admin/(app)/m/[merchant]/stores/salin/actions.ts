"use server";

import { revalidatePath } from "next/cache";
import type { ActionState } from "@/components/admin/action-state";
import { hasPermission } from "@/server/auth/policy";
import { requireMerchant } from "@/server/auth/session";
import { getDb } from "@/server/db/client";
import type { Actor } from "@/server/menu/service";
import { isUuid } from "@/server/menu/validation";
import {
  StoreCopyError,
  copyStoreToTargets,
  parseCopyGroups,
  previewStoreCopies,
  undoStoreCopy,
  type Can,
  type PushRequest,
  type TargetPreview,
  type TargetResult,
} from "@/server/stores/duplicate";
import { trackStaffAction, trackStaffActionDenied, trackStaffActionRejected } from "@/server/telemetry/staff";
import type { StudioAction } from "@/lib/telemetry/events";

const DENIED = "Akun Anda tidak punya izin untuk perubahan ini.";

/** What the "Salin ke cabang" page sends; checked here, since a browser can send anything. */
export interface PushInput {
  sourceStoreId: string;
  targetStoreIds: string[];
  groups: string[];
  keepTargetPrices: boolean;
}

function readPush(input: PushInput): PushRequest {
  if (!input || typeof input !== "object") throw new StoreCopyError("Muat ulang halaman, lalu coba lagi.");
  if (!isUuid(String(input.sourceStoreId))) throw new StoreCopyError("Pilih cabang sumber.");
  const targets = Array.isArray(input.targetStoreIds) ? input.targetStoreIds.map(String) : [];
  if (targets.some((id) => !isUuid(id))) throw new StoreCopyError("Cabang tujuan tidak ditemukan. Muat ulang halaman.");
  return {
    sourceStoreId: input.sourceStoreId,
    targetStoreIds: targets,
    groups: parseCopyGroups(Array.isArray(input.groups) ? input.groups.map(String) : []),
    keepTargetPrices: input.keepTargetPrices !== false,
  };
}

async function staff(slug: string) {
  const context = await requireMerchant(slug);
  const { access } = context;
  const actor: Actor = { merchantId: access.merchantId, membershipId: access.membershipId };
  const can: Can = (code) => hasPermission(access, code);
  return { context, actor, can, allowed: hasPermission(access, "store.write") };
}

/** "Lihat perubahan": what one batch of up to 25 targets would change. Writes nothing, so it is not tracked. */
export async function previewPushAction(slug: string, input: PushInput): Promise<{ error?: string; previews?: TargetPreview[] }> {
  const { actor, can, allowed } = await staff(slug);
  if (!allowed) return { error: DENIED };
  try {
    return { previews: await previewStoreCopies(getDb(), actor, can, readPush(input)) };
  } catch (error) {
    if (error instanceof StoreCopyError) return { error: error.message };
    throw error;
  }
}

/** Runs a tracked copy action: permission, refusals as a message, then a refresh of the Studio pages. */
async function run<T>(action: StudioAction, slug: string, change: (actor: Actor, can: Can) => Promise<T>): Promise<{ error?: string; value?: T }> {
  const { context, actor, can, allowed } = await staff(slug);
  if (!allowed) {
    trackStaffActionDenied(action, context);
    return { error: DENIED };
  }
  let value: T;
  try {
    value = await change(actor, can);
  } catch (error) {
    if (error instanceof StoreCopyError) {
      trackStaffActionRejected(action, context, "rule");
      return { error: error.message };
    }
    throw error;
  }
  trackStaffAction("studio", action, context);
  revalidatePath(`/admin/m/${slug}`, "layout");
  return { value };
}

/**
 * "Salin ke N cabang": one batch of the push. `batchId` is made once per push on the page, so a retry
 * or a double click finds the copies already made and writes nothing again.
 */
export async function pushCopyAction(
  slug: string,
  input: PushInput & { batchId: string; fingerprints: Record<string, string> },
): Promise<{ error?: string; results?: TargetResult[] }> {
  const done = await run("store_setup_copied", slug, (actor, can) => {
    const fingerprints: Record<string, string> = {};
    for (const [id, value] of Object.entries(input?.fingerprints ?? {})) if (isUuid(id)) fingerprints[id] = String(value);
    return copyStoreToTargets(getDb(), actor, can, { ...readPush(input), batchId: String(input?.batchId ?? ""), fingerprints });
  });
  return done.error ? { error: done.error } : { results: done.value };
}

/** "Batalkan penyalinan": puts one target back as it was before that copy. */
export async function undoCopyAction(slug: string, _prev: ActionState, formData: FormData): Promise<ActionState> {
  const copyId = String(formData.get("copyId") ?? "");
  if (!isUuid(copyId)) return { error: "Penyalinan tidak ditemukan. Muat ulang halaman." };
  const done = await run("store_copy_undone", slug, (actor, can) => undoStoreCopy(getDb(), actor, can, copyId));
  return done.error ? { error: done.error } : { saved: Date.now() };
}
