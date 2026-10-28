import "server-only";
import { randomUUID } from "node:crypto";
import { hasPermission } from "@/server/auth/policy";
import type { MerchantAccess } from "@/server/auth/service";
import { ensureMerchantProgram, loadMenuIndex, loadRewardBlocks, loadStaffNames } from "@/server/crm-bridge";
import { crmDb, type CrmConn } from "@/server/crm/db";
import { formatDateId, senderModes } from "@/server/crm/messaging";
import { readSavedProgram } from "@/server/crm/program";
import type { StoreScope } from "@/server/crm/scope";
import { STARTER_QUICK_PICKS, listSetupRuns, popularDishIds, rewardIsHidden, starterNewTriggers, starterPreset } from "@/server/crm/starter";
import { starterMessagesPlan } from "@/lib/crm/starter-copy";
import { automationStyleKey, readyStyleKeys } from "@/server/crm/styles";
import { getDb } from "@/server/db/client";
import type { StarterCard, StarterHistory } from "../_ui/StarterPack";

/** The reward chips: the most ordered dishes still on the menu, then the menu in order, up to {@link STARTER_QUICK_PICKS}. */
export function quickPickIds(dishes: readonly { id: string }[], popular: readonly string[], blocked: ReadonlyMap<string, string> = new Map()): string[] {
  const known = new Set(dishes.map((d) => d.id));
  const picks = popular.filter((id) => known.has(id) && !blocked.has(id));
  for (const d of dishes) if (picks.length < STARTER_QUICK_PICKS && !picks.includes(d.id) && !blocked.has(d.id)) picks.push(d.id);
  return picks;
}

/** The style keys WhatsApp can send now; none while no sender is set up. */
export async function readyStylesNow(crm: CrmConn, merchantId: string): Promise<Set<string>> {
  const mode = senderModes().whatsapp;
  if (mode === "off") return new Set();
  return readyStyleKeys(crm, merchantId);
}

/**
 * "Pakai pengaturan yang disarankan" (#400 unit 8, spec §10 D), read by the programme's mode. Null
 * once the merchant saved a programme. Staff without crm.write, or limited to some stores, see the
 * card without its button.
 */
export async function loadStarterCard(access: MerchantAccess, storeScope: StoreScope, now = new Date()): Promise<StarterCard | null> {
  const db = getDb();
  const crm = crmDb(db);
  const merchantId = access.merchantId;
  if (await readSavedProgram(crm, merchantId)) return null;
  // The mode from the row, created in the business type's mode if this runs before the layout's (#575).
  const preset = starterPreset((await ensureMerchantProgram(db, merchantId)).mode);
  // A hidden card reward must be on sale at every branch, as on the programme page (T-31, #573 U-B).
  const hidden = rewardIsHidden(preset);
  const [menu, popular, ready, blocks, newTriggers] = await Promise.all([
    loadMenuIndex(db, merchantId),
    popularDishIds(crm, merchantId, now),
    readyStylesNow(crm, merchantId),
    hidden ? loadRewardBlocks(db, merchantId) : Promise.resolve(new Map<string, string>()),
    starterNewTriggers(crm, merchantId, preset),
  ]);
  if (!menu.dishes.length) return null;
  const byId = new Map(menu.dishes.map((d) => [d.id, d.name]));
  const picks = quickPickIds(menu.dishes, popular, blocks);
  return {
    mode: preset.mode,
    programLine: preset.programLine,
    rewardLine: preset.rewardLine,
    messagesLine: starterMessagesPlan(newTriggers),
    doneLine: preset.doneLine,
    waitLine: preset.waitLine,
    ownLine: preset.ownLine,
    choices: picks.map((id) => ({ id, name: byId.get(id)! })),
    dishes: menu.dishes.map((d) => ({ id: d.id, name: d.name, blocked: blocks.get(d.id) ?? null })),
    messagesWaiting: preset.automations.some((a) => !ready.has(automationStyleKey(a.trigger, a.style))),
    canApply: hasPermission(access, "crm.write") && !storeScope,
    creationKey: `starter-${randomUUID()}`,
  };
}

/** Riwayat: "19 Okt · Paket awal dinyalakan oleh Jamal", newest first. */
export async function loadStarterHistory(access: MerchantAccess, storeScope: StoreScope): Promise<StarterHistory[]> {
  const db = getDb();
  const runs = await listSetupRuns(crmDb(db), access.merchantId);
  if (!runs.length) return [];
  const names = await loadStaffNames(
    db,
    access.merchantId,
    runs.map((r) => r.createdBy).filter((id): id is string => Boolean(id)),
  );
  const canUndo = hasPermission(access, "crm.write") && !storeScope;
  return runs.map((run) => {
    const by = run.createdBy ? names.get(run.createdBy) : undefined;
    return {
      id: run.id,
      text: `${formatDateId(run.createdAt)} · Paket awal dinyalakan${by ? ` oleh ${by.split(" ")[0]}` : ""}`,
      undone: run.undoneAt ? `Dibatalkan ${formatDateId(run.undoneAt)}` : null,
      canUndo: canUndo && !run.undoneAt,
    };
  });
}
