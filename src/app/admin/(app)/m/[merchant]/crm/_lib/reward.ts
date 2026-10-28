import "server-only";
import { hasPermission } from "@/server/auth/policy";
import type { MerchantAccess } from "@/server/auth/service";
import { loadMenuIndex } from "@/server/crm-bridge";
import { crmDb } from "@/server/crm/db";
import { readSavedProgram } from "@/server/crm/program";
import { POINTS_REWARD_DEFAULT, activePointsReward } from "@/server/crm/reward";
import { popularDishIds } from "@/server/crm/starter";
import type { StoreScope } from "@/server/crm/scope";
import { getDb } from "@/server/db/client";
import { formatDate } from "../_ui/format";
import type { RewardCard } from "../_ui/PointsReward";
import { quickPickIds } from "./starter";

/**
 * "Tambah hadiah" (#558): shown on Poin & hadiah for staff who can save it, when the points programme
 * is saved and no points reward is on yet. The chips are the most ordered dishes, the first one picked,
 * and the points start at the Paket awal reward's, so a merchant who likes both taps once.
 */
export async function loadRewardCard(access: MerchantAccess, storeScope: StoreScope, now = new Date()): Promise<{ card: RewardCard | null; scheduledFrom: string | null }> {
  const none = { card: null, scheduledFrom: null };
  if (!hasPermission(access, "crm.write") || storeScope) return none;
  const db = getDb();
  const crm = crmDb(db);
  const merchantId = access.merchantId;
  const program = await readSavedProgram(crm, merchantId);
  if (!program || program.mode !== "points") return none;
  const existing = await activePointsReward(crm, merchantId, now);
  // A reward that starts later is on: the card would add a second one that overlaps it.
  if (existing) return { card: null, scheduledFrom: existing.startsAt && existing.startsAt > now ? formatDate(existing.startsAt) : null };
  const [menu, popular] = await Promise.all([loadMenuIndex(db, merchantId), popularDishIds(crm, merchantId, now)]);
  if (!menu.dishes.length) return none;
  const byId = new Map(menu.dishes.map((d) => [d.id, d.name]));
  const card: RewardCard = {
    choices: quickPickIds(menu.dishes, popular).map((id) => ({ id, name: byId.get(id)! })),
    dishes: menu.dishes.map((d) => ({ id: d.id, name: d.name })),
    pointsCost: POINTS_REWARD_DEFAULT.pointsCost ?? 0,
    validDays: POINTS_REWARD_DEFAULT.validDays,
    spendPerPoint: program.spendPerPoint,
  };
  return { card, scheduledFrom: null };
}
