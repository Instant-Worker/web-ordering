import "server-only";
import type { Kysely } from "kysely";
import { crmDb } from "@/server/crm/db";
import { resolveCustomerId } from "@/server/crm/customers";
import { memberIdForPhone, readGuestSession } from "@/server/crm/guest";
import type { DB } from "@/server/db/types";

/**
 * What Kak Servi may know of a guest's past orders (ROB-05f, ADR-107, ADR-091). A typed number proves nothing, so the history is read
 * only for a guest whose number was proven by a code: on the web the guest session behind the member cookie must be verified, on WhatsApp the
 * number's identity must carry `verified_at`. For anyone else these functions return null and no order is read. The customer id stays on the
 * server: the offer log holds only the keyed hash of the session, never this id or the number. Every query is scoped by `merchant_id`
 * and the orders by `store_id`.
 */

/** A dish ordered at least this many times (in separate orders) is a favourite; once is a try, not a habit (assumption). */
export const FAVOURITE_MIN_ORDERS = 2;
/** The look-back for favourites, and the age under which a dish counts as new (assumptions). */
export const FAVOURITE_DAYS = 180;
export const NEWDISH_DAYS = 30;
/** Most dishes handed to the engine per way; it offers one. */
const LIMIT = 10;

/** The member behind a verified web guest session (the `servana_member` cookie), or null: no cookie, an expired or signed-out ("Bukan saya") session, or a number typed without a code. */
export async function verifiedCustomerOfSession(db: Kysely<DB>, merchantId: string, token: string | null | undefined, now: Date): Promise<string | null> {
  const crm = crmDb(db);
  const session = await readGuestSession(crm, merchantId, token, now);
  return session?.verified ? memberIdForPhone(crm, merchantId, session.phone) : null;
}

/** The member who owns a phone number the code proved, or null for a number that never was (WhatsApp has no cookie to sign out of). */
export async function verifiedCustomerOfPhone(db: Kysely<DB>, merchantId: string, phone: string): Promise<string | null> {
  const identity = await db
    .selectFrom("crm_identities")
    .select("customer_id")
    .where("merchant_id", "=", merchantId)
    .where("kind", "=", "phone")
    .where("value", "=", phone)
    .where("verified_at", "is not", null)
    .executeTakeFirst();
  return identity ? resolveCustomerId(crmDb(db), merchantId, identity.customer_id) : null;
}

export interface GuestDishes {
  /** Dishes of this branch the member ordered at least twice in the last 180 days, most orders first, then the most recent. */
  favourites: string[];
  /** Dishes added to the menu after the member's first order and within the last 30 days, which the member never ordered at this merchant. Empty for a member with no order. */
  newDishes: string[];
}

/** The member's favourites and the new dishes for them. Counted orders only (`counted_spend > 0`, the rule of the affinity job), so test and cancelled orders never count. */
export async function guestDishes(db: Kysely<DB>, input: { merchantId: string; storeId: string; customerId: string; now: Date; wantFavourites: boolean; wantNew: boolean }): Promise<GuestDishes> {
  const { merchantId, storeId, customerId, now } = input;
  const counted = () =>
    db
      .selectFrom("crm_orders as o")
      .innerJoin("crm_order_items as i", (join) => join.onRef("i.crm_order_id", "=", "o.id").on("i.depth", "=", 0))
      .where("o.merchant_id", "=", merchantId)
      .where("o.customer_id", "=", customerId)
      .where("o.counted_spend", ">", "0");
  const favourites = input.wantFavourites
    ? (
        await counted()
          .select("i.dish_id")
          .where("o.store_id", "=", storeId)
          .where("o.ordered_at", ">", new Date(now.getTime() - FAVOURITE_DAYS * 86_400_000))
          .groupBy("i.dish_id")
          .having((eb) => eb(eb.fn.count("o.id").distinct(), ">=", FAVOURITE_MIN_ORDERS))
          .orderBy((eb) => eb.fn.count("o.id").distinct(), "desc")
          .orderBy((eb) => eb.fn.max("o.ordered_at"), "desc")
          .orderBy("i.dish_id")
          .limit(LIMIT)
          .execute()
      ).map((r) => r.dish_id)
    : [];
  if (!input.wantNew) return { favourites, newDishes: [] };
  // "New" means new to this guest: added after their first order here, and not ordered by them at any branch of the merchant.
  const first = await counted().select((eb) => eb.fn.min("o.ordered_at").as("first")).executeTakeFirst();
  if (!first?.first) return { favourites, newDishes: [] };
  const since = new Date(Math.max(first.first.getTime(), now.getTime() - NEWDISH_DAYS * 86_400_000));
  const fresh = await db
    .selectFrom("dishes")
    .select("id")
    .where("merchant_id", "=", merchantId)
    .where("kind", "=", "item")
    .where("deleted_at", "is", null)
    .where("created_at", ">", since)
    .where("id", "not in", counted().select("i.dish_id"))
    .orderBy("created_at", "desc")
    .orderBy("id")
    .limit(LIMIT)
    .execute();
  return { favourites, newDishes: fresh.map((r) => r.id) };
}
