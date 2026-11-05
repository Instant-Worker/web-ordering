import type { Kysely } from "kysely";
import type { DB } from "@/server/db/types";
import { STAFF_HOLD_MS } from "./conversation";

/**
 * Guests waiting for staff (ADR-090, part d3), for the card on Hari ini. It is not an inbox: the number, the first
 * 80 characters of the last message and when staff were asked, nothing else. `reach` is the branches the viewer may
 * see (null: all); a conversation of any other branch, or of another merchant, is not listed and cannot be handed back.
 */

export interface WaitingGuest {
  id: string;
  peer: string;
  storeId: string;
  storeName: string;
  since: Date;
  /** Until when the agent stays quiet if nobody hands the chat back: 12 hours from the guest's last message, as `claimInbound` releases it. */
  holdsUntil: Date;
  reason: "guest" | "ai_off" | "unclear";
  snippet: string | null;
}

/** The card lists at most this many; a list that reaches it is shown as "50+". */
export const WAITING_LIMIT = 50;

export async function listWaitingGuests(db: Kysely<DB>, merchantId: string, reach: ReadonlySet<string> | null, now = new Date()): Promise<WaitingGuest[]> {
  if (reach && reach.size === 0) return [];
  let query = db
    .selectFrom("wa_order_conversations as c")
    .innerJoin("stores as s", (join) => join.onRef("s.id", "=", "c.store_id").onRef("s.merchant_id", "=", "c.merchant_id"))
    .select(["c.id", "c.peer", "c.store_id", "s.name as store_name", "c.needs_staff_since", "c.needs_staff_reason", "c.last_guest_snippet", "c.last_inbound_at"])
    .where("c.merchant_id", "=", merchantId)
    .where("c.agent_state", "=", "needs_staff")
    // The same clock as the hold: every message of the guest moves `last_inbound_at`, and the agent stays quiet until 12 hours after it.
    .where("c.last_inbound_at", ">", new Date(now.getTime() - STAFF_HOLD_MS));
  if (reach) query = query.where("c.store_id", "in", [...reach]);
  const rows = await query.orderBy("c.last_inbound_at", "desc").limit(WAITING_LIMIT).execute();
  return rows.map((r) => {
    const since = r.needs_staff_since as Date;
    return {
      id: r.id,
      peer: r.peer,
      storeId: r.store_id as string,
      storeName: r.store_name,
      since,
      holdsUntil: new Date(r.last_inbound_at.getTime() + STAFF_HOLD_MS),
      reason: r.needs_staff_reason === "ai_off" || r.needs_staff_reason === "unclear" ? r.needs_staff_reason : "guest",
      snippet: r.last_guest_snippet,
    };
  });
}

/**
 * "Kembalikan ke agen": the agent answers this guest again, the snippet is dropped, and the next hand-over tells
 * staff again (the notice lock is opened). Nothing is sent to the guest. False when there was nothing to hand back
 * (already returned, another branch, another merchant).
 */
export async function handBackToAgent(db: Kysely<DB>, merchantId: string, reach: ReadonlySet<string> | null, conversationId: string, now = new Date()): Promise<boolean> {
  if (reach && reach.size === 0) return false;
  let query = db
    .updateTable("wa_order_conversations")
    .set({ agent_state: "active", needs_staff_reason: null, needs_staff_since: null, staff_notified_at: null, last_guest_snippet: null, unclear_streak: 0, updated_at: now })
    .where("id", "=", conversationId)
    .where("merchant_id", "=", merchantId)
    .where("agent_state", "=", "needs_staff");
  if (reach) query = query.where("store_id", "in", [...reach]);
  const done = await query.returning("id").executeTakeFirst();
  return Boolean(done);
}
