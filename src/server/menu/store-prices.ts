import { distinctStoreNames } from "@/lib/stores/names";
import type { Kysely } from "kysely";
import type { DB } from "@/server/db/types";
import { queueAvailabilityNotices } from "@/server/counter/printing";
import { accessibleStoreIds } from "@/server/stores/access";
import { FREE_CONFIRM_MESSAGE, needsFreeConfirmation } from "@/lib/menu/free-price";
import { MenuError, type Actor } from "./service";

/** One store and channel where a dish can be sold. No saved row means base price and available. */
export interface StoreDishPrice {
  storeId: string;
  storeName: string;
  channel: string;
  /** Null means the dish's base price. */
  price: number | null;
  isAvailable: boolean;
}

export interface StoreDishPriceInput {
  storeId: string;
  channel: string;
  price: number | null;
  isAvailable: boolean;
}

/**
 * Active stores × the channels each has enabled, with any override saved for this dish.
 * A membership with rows in `membership_stores` sees only those stores; one without rows, or a
 * platform admin (null, or a support membership, which ignores any store list it kept; ADR-033), sees
 * every store of the merchant.
 */
export async function getDishStorePrices(
  db: Kysely<DB>,
  merchantId: string,
  dishId: string,
  membershipId: string | null,
): Promise<StoreDishPrice[]> {
  const rows = await db
    .selectFrom("stores as s")
    .innerJoin("store_channels as sc", "sc.store_id", "s.id")
    .leftJoin("store_dish_prices as p", (join) =>
      join.onRef("p.store_id", "=", "s.id").onRef("p.channel", "=", "sc.channel").on("p.dish_id", "=", dishId),
    )
    .select(["s.id as storeId", "s.name as storeName", "s.code as storeCode", "sc.channel", "p.price", "p.is_available"])
    .where("s.merchant_id", "=", merchantId)
    .where("s.is_active", "=", true)
    .where("s.deleted_at", "is", null)
    .where("sc.is_enabled", "=", true)
    .$if(membershipId !== null, (query) =>
      query.where((eb) =>
        eb.or([
          eb.exists(
            eb.selectFrom("memberships as m").select("m.id").where("m.id", "=", membershipId!).where("m.is_platform_support", "=", true),
          ),
          eb.not(
            eb.exists(
              eb.selectFrom("membership_stores as ms").select("ms.store_id").where("ms.membership_id", "=", membershipId!),
            ),
          ),
          eb.exists(
            eb
              .selectFrom("membership_stores as ms")
              .select("ms.store_id")
              .where("ms.membership_id", "=", membershipId!)
              .whereRef("ms.store_id", "=", "s.id"),
          ),
        ]),
      ),
    )
    .orderBy("s.name")
    .orderBy("sc.channel")
    .execute();
  const names = distinctStoreNames([...new Map(rows.map((r) => [r.storeId, { id: r.storeId, name: r.storeName, code: r.storeCode }])).values()]);
  return rows.map((row) => ({
    storeId: row.storeId,
    storeName: names.get(row.storeId) ?? row.storeName,
    channel: row.channel,
    price: row.price === null ? null : Number(row.price),
    isAvailable: row.is_available ?? true,
  }));
}

/**
 * Saves every store/channel row for one dish. A row back at the defaults (base price, available)
 * is deleted rather than stored. Changing a price needs `canChangePrice`; changing availability
 * needs `canChangeAvailability`; rows the user may not change must come back unchanged.
 */
export async function saveDishStorePrices(
  db: Kysely<DB>,
  actor: Actor,
  dishId: string,
  input: StoreDishPriceInput[],
  {
    canChangePrice,
    canChangeAvailability,
    freeConfirmed,
  }: {
    canChangePrice: boolean;
    canChangeAvailability: boolean;
    /**
     * The rows (`<storeId>:<channel>`) whose "Gratis?" tick was sent. Required, so a caller cannot
     * skip the Rp0 question by leaving it out; one that changes no price passes `[]`.
     */
    freeConfirmed: readonly string[];
  },
): Promise<void> {
  await db.transaction().execute(async (trx) => {
    const dish = await trx
      .selectFrom("dishes")
      .select(["id", "name", "kind", "base_price"])
      .where("merchant_id", "=", actor.merchantId)
      .where("id", "=", dishId)
      .where("deleted_at", "is", null)
      .forUpdate()
      .executeTakeFirst();
    if (!dish) throw new MenuError("Item menu tidak ditemukan.");

    // Only the stores this staff member may manage are loaded, so a row for any other store is refused below.
    const current = await getDishStorePrices(trx, actor.merchantId, dishId, actor.membershipId);
    const byKey = new Map(current.map((row) => [`${row.storeId}:${row.channel}`, row]));
    const availability = new Map<string, { channel: string; isAvailable: boolean }[]>();

    for (const row of input) {
      const before = byKey.get(`${row.storeId}:${row.channel}`);
      // Only this staff member's stores of this merchant with the channel enabled are offered.
      if (!before) throw new MenuError("Toko atau cara pesan tidak ditemukan. Muat ulang halaman.");
      const priceChanged = before.price !== row.price;
      const availabilityChanged = before.isAvailable !== row.isAvailable;
      if (!priceChanged && !availabilityChanged) continue;
      if (priceChanged && !canChangePrice) throw new MenuError("Akun Anda tidak punya izin mengubah harga.");
      // A store price changing to Rp0 makes the item free there: asked like the base price (#433).
      if (
        priceChanged &&
        row.price === 0 &&
        needsFreeConfirmation({
          price: 0,
          canPrice: canChangePrice,
          confirmed: freeConfirmed.includes(`${row.storeId}:${row.channel}`),
          kind: dish.kind === "modifier" ? "modifier" : "item",
          previousPrice: before.price ?? Number(dish.base_price),
        })
      ) {
        throw new MenuError(FREE_CONFIRM_MESSAGE);
      }
      if (availabilityChanged && !canChangeAvailability) {
        throw new MenuError("Akun Anda tidak punya izin mengubah ketersediaan.");
      }
      if (availabilityChanged) {
        availability.set(row.storeId, [...(availability.get(row.storeId) ?? []), { channel: row.channel, isAvailable: row.isAvailable }]);
      }

      if (row.price === null && row.isAvailable) {
        await trx
          .deleteFrom("store_dish_prices")
          .where("store_id", "=", row.storeId)
          .where("dish_id", "=", dishId)
          .where("channel", "=", row.channel)
          .execute();
      } else {
        await trx
          .insertInto("store_dish_prices")
          .values({
            store_id: row.storeId,
            dish_id: dishId,
            channel: row.channel,
            price: row.price,
            is_available: row.isAvailable,
          })
          .onConflict((oc) =>
            oc.columns(["store_id", "dish_id", "channel"]).doUpdateSet({ price: row.price, is_available: row.isAvailable }),
          )
          .execute();
      }
      await trx
        .insertInto("settings_audit_log")
        .values({
          merchant_id: actor.merchantId,
          store_id: row.storeId,
          table_name: "store_dish_prices",
          record_id: `${dishId}:${row.channel}`,
          changed_by: actor.membershipId,
          changed_via: "web_admin",
          old_value: JSON.stringify({ price: before.price, isAvailable: before.isAvailable }),
          new_value: JSON.stringify({ price: row.price, isAvailable: row.isAvailable }),
        })
        .execute();
    }
    // Counter prints a notice at each store whose availability changed, when the store asks for it (#122).
    const at = new Date();
    for (const [storeId, changes] of availability) {
      await queueAvailabilityNotices(trx, {
        merchantId: actor.merchantId,
        storeId,
        dishName: dish.name,
        changes,
        storeChannels: current.filter((r) => r.storeId === storeId).map((r) => r.channel),
        membershipId: actor.membershipId,
        deviceId: null,
        via: "studio",
        at,
      });
    }
  });
}

/** A menu item's availability at one store, over the channels that store has switched on. */
export interface StoreItemAvailability {
  dishId: string;
  name: string;
  /** Sold out on every enabled channel. */
  soldOut: boolean;
  /** Sold out on some enabled channels but not all, set per channel in the item editor. */
  mixed: boolean;
}

/**
 * The merchant's active menu items at one store for Stok's sold-out switches (#188). Empty when the
 * store is not one the staff member may manage, has no enabled channel, or belongs to another merchant.
 * An item the store does not sell (#421) is left out: it is not "Habis" there, it is off the menu.
 */
export async function listStoreItemAvailability(db: Kysely<DB>, actor: Actor, storeId: string): Promise<StoreItemAvailability[]> {
  const allowed = await accessibleStoreIds(db, actor.merchantId, actor.membershipId);
  if (allowed && !allowed.has(storeId)) return [];
  const channels = await db
    .selectFrom("store_channels as sc")
    .innerJoin("stores as s", "s.id", "sc.store_id")
    .select("sc.channel")
    .where("s.id", "=", storeId)
    .where("s.merchant_id", "=", actor.merchantId)
    .where("s.deleted_at", "is", null)
    .where("sc.is_enabled", "=", true)
    .execute();
  if (!channels.length) return [];
  const enabled = channels.map((c) => c.channel);
  const rows = await db
    .selectFrom("dishes as d")
    .leftJoin("store_dish_prices as p", (join) =>
      join.onRef("p.dish_id", "=", "d.id").on("p.store_id", "=", storeId).on("p.channel", "in", enabled),
    )
    .select(["d.id", "d.name", (eb) => eb.fn.count<string>("p.channel").filterWhere("p.is_available", "=", false).as("off")])
    .where("d.merchant_id", "=", actor.merchantId)
    .where("d.kind", "=", "item")
    .where("d.is_active", "=", true)
    .where("d.deleted_at", "is", null)
    .where(({ not, exists, selectFrom }) =>
      not(exists(selectFrom("store_dish_not_sold as ns").select("ns.dish_id").whereRef("ns.dish_id", "=", "d.id").where("ns.store_id", "=", storeId))),
    )
    .groupBy(["d.id", "d.name"])
    .orderBy("d.name")
    .execute();
  return rows.map((row) => {
    const off = Number(row.off);
    return { dishId: row.id, name: row.name, soldOut: off === enabled.length, mixed: off > 0 && off < enabled.length };
  });
}

/**
 * Marks one item sold out (or available again) on every enabled channel of one store, keeping its
 * prices. It saves through `saveDishStorePrices`, so the store access check, the audit row and the
 * Counter notice are the same as in the item editor.
 */
export async function setDishSoldOut(
  db: Kysely<DB>,
  actor: Actor,
  storeId: string,
  dishId: string,
  soldOut: boolean,
  { canChangeAvailability }: { canChangeAvailability: boolean },
): Promise<void> {
  const rows = (await getDishStorePrices(db, actor.merchantId, dishId, actor.membershipId)).filter((row) => row.storeId === storeId);
  if (!rows.length) throw new MenuError("Cabang tidak ditemukan. Muat ulang halaman.");
  await saveDishStorePrices(
    db,
    actor,
    dishId,
    rows.map((row) => ({ storeId: row.storeId, channel: row.channel, price: row.price, isAvailable: !soldOut })),
    { canChangePrice: false, canChangeAvailability, freeConfirmed: [] },
  );
}
