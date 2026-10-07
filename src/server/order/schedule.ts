import type { Kysely } from "kysely";
import type { DB } from "@/server/db/types";
import { getStoreChannels, getStoreClosures, getStoreHours } from "@/server/stores/config";
import { checkPickup, preorderSlots, type PreorderSettings } from "./preorder";

/** The store's pickup slots for a scheduled takeaway order, from its hours and closures in its own zone. */
export async function pickupSlots(db: Kysely<DB>, storeId: string, timeZone: string, settings: PreorderSettings, now: Date) {
  if (!settings.enabled) return [];
  const [ranges, closures] = await Promise.all([
    getStoreHours(db, storeId),
    getStoreClosures(db, storeId, new Date(now.getTime() - 86_400_000).toISOString().slice(0, 10)),
  ]);
  return preorderSlots({ settings, ranges, closedDates: new Set(closures.map((c) => c.date)), timeZone, now });
}

/** The takeaway pickup slots the store offers now, for a till to pick from; none when pre-order is off. */
export async function takeawayPickupSlots(db: Kysely<DB>, storeId: string, now: Date) {
  const config = (await getStoreChannels(db, storeId)).find((c) => c.channel === "takeaway");
  const preorder = config?.isEnabled && config.preorder?.enabled ? config.preorder : null;
  const store = await db.selectFrom("stores").select("timezone").where("id", "=", storeId).executeTakeFirstOrThrow();
  const slots = preorder ? await pickupSlots(db, storeId, store.timezone, preorder, now) : [];
  return { enabled: preorder !== null, timeZone: store.timezone, slots: slots.map((slot) => ({ at: slot.at.toISOString(), date: slot.date, time: slot.time })) };
}

/**
 * Checks a pickup time for an order taken on a channel of the store, the same way guest checkout does
 * (ADR-043): only takeaway with pre-order on schedules, and only to a slot offered now. The refusal
 * carries the slots still open so the caller can offer them.
 */
export async function scheduleForStore(db: Kysely<DB>, storeId: string, channel: string, requested: Date | null, now: Date) {
  if (requested === null) return { ok: true as const, schedule: null };
  const config = channel === "takeaway" ? (await getStoreChannels(db, storeId)).find((c) => c.channel === "takeaway") : undefined;
  const preorder = config?.isEnabled && config.preorder?.enabled ? config.preorder : null;
  const store = await db.selectFrom("stores").select("timezone").where("id", "=", storeId).executeTakeFirstOrThrow();
  const slots = preorder ? await pickupSlots(db, storeId, store.timezone, preorder, now) : [];
  const result = checkPickup(requested, preorder, slots);
  return result.ok ? result : { ...result, slots };
}
