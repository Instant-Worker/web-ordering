import "server-only";
import { randomUUID } from "node:crypto";
import type { Expression, ExpressionBuilder, Kysely, SqlBool, Transaction } from "kysely";
import type { DB } from "@/server/db/types";
import type { ObjectStorage } from "@/server/storage/object-storage";
import { groupIdentity, reusableGroups, type GroupRow, type ReusableGroup } from "@/lib/menu/reusable-groups";
import type { ProcessedPhoto } from "./photo";
import { insertDishPhotoRow, putDishPhoto, removeDishPhotoFiles, type StoredDishPhoto } from "./photos";
import { PUSH_MENU } from "@/server/pos/menu-jobs";
import { DEFAULT_PRICE_CHANNEL, posPriceChannelOf } from "@/server/pos/factory";
import { accessibleStoreIds } from "@/server/stores/access";
import { MenuError, audit, friendlyDbError, insertCategory, insertDish, type Actor } from "./service";

export const QUICK_ADD_MAX_GROUPS = 10;

type GroupFilter = (eb: ExpressionBuilder<DB & { g: DB["customization_groups"]; d: DB["dishes"] }, "g" | "d">) => Expression<SqlBool>;

/**
 * The merchant's customization groups that `which` picks, with their options and each option's store
 * and channel prices, as the picker and the copy both compare them (`groupIdentity`). One query and
 * one tenant filter: every join carries the group's merchant_id, so the where on g.merchant_id is
 * what keeps another merchant's groups out (and a test sees it if it goes).
 */
async function loadGroupRows(db: Kysely<DB> | Transaction<DB>, merchantId: string, which: GroupFilter): Promise<GroupRow[]> {
  const rows = await db
    .selectFrom("customization_groups as g")
    .innerJoin("dishes as d", (join) => join.onRef("d.id", "=", "g.parent_dish_id").onRef("d.merchant_id", "=", "g.merchant_id"))
    .innerJoin("customization_options as o", (join) => join.onRef("o.group_id", "=", "g.id").onRef("o.merchant_id", "=", "g.merchant_id"))
    .innerJoin("dishes as child", (join) => join.onRef("child.id", "=", "o.child_dish_id").onRef("child.merchant_id", "=", "g.merchant_id"))
    .select([
      "g.id as group_id",
      "g.name as group_name",
      "g.name_en as group_name_en",
      "g.min_select",
      "g.max_select",
      "g.parent_dish_id",
      "g.shared_group_id",
      "o.id as option_id",
      "o.child_dish_id",
      "o.price_delta",
      "o.max_qty",
      "o.is_default",
      "child.name",
      "child.name_en",
      "child.is_active",
    ])
    .where("g.merchant_id", "=", merchantId)
    .where("child.deleted_at", "is", null)
    .where(which)
    .orderBy("d.name")
    .orderBy("g.sort_order")
    .orderBy("g.id")
    .orderBy("o.sort_order")
    .orderBy("child.name")
    .execute();
  const overrides = rows.length
    ? await db
        .selectFrom("option_price_overrides as po")
        .innerJoin("customization_options as o", "o.id", "po.option_id")
        .select(["po.option_id", "po.store_id", "po.channel", "po.price_delta"])
        .where("o.merchant_id", "=", merchantId)
        .where("po.option_id", "in", rows.map((r) => r.option_id))
        .execute()
    : [];
  const groups = new Map<string, GroupRow>();
  for (const r of rows) {
    let group = groups.get(r.group_id);
    if (!group) {
      group = {
        id: r.group_id,
        dishId: r.parent_dish_id,
        sharedGroupId: r.shared_group_id,
        name: r.group_name,
        nameEn: r.group_name_en,
        minSelect: r.min_select,
        maxSelect: r.max_select,
        options: [],
      };
      groups.set(r.group_id, group);
    }
    group.options.push({
      childDishId: r.child_dish_id,
      name: r.name,
      nameEn: r.name_en,
      priceDelta: Number(r.price_delta),
      maxQty: r.max_qty,
      isDefault: r.is_default,
      isActive: r.is_active,
      overrides: overrides
        .filter((po) => po.option_id === r.option_id)
        .map((po) => ({ storeId: po.store_id, channel: po.channel, priceDelta: Number(po.price_delta) })),
    });
  }
  return [...groups.values()];
}

/** The customization groups on the merchant's menu dishes, one entry per distinct group, for the quick-add picker. */
export async function listReusableGroups(db: Kysely<DB>, merchantId: string): Promise<ReusableGroup[]> {
  const rows = await loadGroupRows(db, merchantId, (eb) =>
    eb.and([eb("d.kind", "=", "item"), eb("d.is_active", "=", true), eb("d.deleted_at", "is", null)]),
  );
  return reusableGroups(rows);
}

/**
 * Copies groups of other menu dishes onto `dishId`, in the order given: the rule, the options with
 * the same child dishes, and each option's per-store prices. Every group must be the merchant's.
 */
async function copyGroups(
  trx: Transaction<DB>,
  actor: Actor,
  dishId: string,
  groupIds: string[],
  source: string,
  { canChangePrice }: { canChangePrice: boolean },
): Promise<void> {
  if (groupIds.length === 0) return;
  if (new Set(groupIds).size !== groupIds.length) throw new MenuError("Satu grup pilihan dipilih dua kali. Muat ulang halaman.");
  const last = await trx
    .selectFrom("customization_groups")
    .select((eb) => eb.fn.max("sort_order").as("max"))
    .where("merchant_id", "=", actor.merchantId)
    .where("parent_dish_id", "=", dishId)
    .executeTakeFirst();
  const start = (last?.max ?? -1) + 1;
  const sources = await trx
    .selectFrom("customization_groups as g")
    .innerJoin("dishes as d", (join) => join.onRef("d.id", "=", "g.parent_dish_id").onRef("d.merchant_id", "=", "g.merchant_id"))
    .select(["g.id", "g.name", "g.name_en", "g.min_select", "g.max_select", "g.shared_group_id"])
    .where("g.merchant_id", "=", actor.merchantId)
    .where("g.id", "in", groupIds)
    .where("d.deleted_at", "is", null)
    // Only the group rows: a bare FOR UPDATE would also lock the joined dish, and `deleteDish`
    // takes the dish first and the family second, so that would invert the lock order (review of #180).
    .forUpdate("g")
    .execute();
  if (sources.length !== groupIds.length) throw new MenuError("Grup pilihan tidak ditemukan. Muat ulang halaman.");
  const byId = new Map(sources.map((g) => [g.id, g]));
  // A replayed form or a double tap would stack the same group twice, and a required group copied
  // twice makes the guest pick (and pay for) it twice. "The same" is groupIdentity, as in the picker,
  // so the picker never offers what this refuses. The target's own groups and the picked ones are
  // read in one query; a group of the dish itself is one of its own, so it is refused too.
  const compared = await loadGroupRows(trx, actor.merchantId, (eb) => eb.or([eb("g.parent_dish_id", "=", dishId), eb("g.id", "in", groupIds)]));
  const onTarget = new Set(compared.filter((g) => g.dishId === dishId).map((g) => groupIdentity(g)));
  // A shared group (ADR-056) is one group even where its copies' store prices differ: the picker
  // leaves it out for an item that has a member already, and so does the copy.
  const familiesOnTarget = new Set(compared.filter((g) => g.dishId === dishId && g.sharedGroupId).map((g) => g.sharedGroupId));
  const picked = new Set<string>();
  for (const sourceId of groupIds) {
    const row = compared.find((g) => g.id === sourceId);
    if (!row) continue; // no option rows at all: refused below as a group with nothing to pick
    const identity = groupIdentity(row);
    if (onTarget.has(identity) || (row.sharedGroupId && familiesOnTarget.has(row.sharedGroupId))) throw new MenuError(`Item ini sudah punya grup ${row.name} dengan aturan dan pilihan yang sama.`);
    if (picked.has(identity)) throw new MenuError(`Grup ${row.name} dipilih dua kali dengan isi yang sama. Pilih salah satu.`);
    picked.add(identity);
  }
  // Copying a priced option sets a guest price, so it needs the same permission as typing one.
  if (!canChangePrice) {
    const priced = await trx
      .selectFrom("customization_options as o")
      .innerJoin("customization_groups as g", (join) => join.onRef("g.id", "=", "o.group_id").onRef("g.merchant_id", "=", "o.merchant_id"))
      .innerJoin("dishes as child", (join) => join.onRef("child.id", "=", "o.child_dish_id").onRef("child.merchant_id", "=", "o.merchant_id"))
      .leftJoin("option_price_overrides as po", "po.option_id", "o.id")
      .select("g.name")
      .where("o.merchant_id", "=", actor.merchantId)
      .where("o.group_id", "in", groupIds)
      .where("child.is_active", "=", true)
      .where("child.deleted_at", "is", null)
      .where((eb) => eb.or([eb("o.price_delta", "<>", "0"), eb("po.price_delta", "<>", "0")]))
      .limit(1)
      .executeTakeFirst();
    if (priced) throw new MenuError(`Grup ${priced.name} punya pilihan berbayar. Akun Anda tidak punya izin mengubah harga.`);
  }
  for (const [index, sourceId] of groupIds.entries()) {
    const original = byId.get(sourceId)!;
    // The copy and its source become one shared group (ADR-056): an edit to either changes both.
    let sharedGroupId = original.shared_group_id;
    if (!sharedGroupId) {
      sharedGroupId = randomUUID();
      await trx.updateTable("customization_groups").set({ shared_group_id: sharedGroupId }).where("merchant_id", "=", actor.merchantId).where("id", "=", sourceId).execute();
    }
    const group = await trx
      .insertInto("customization_groups")
      .values({
        merchant_id: actor.merchantId,
        parent_dish_id: dishId,
        name: original.name,
        name_en: original.name_en,
        min_select: original.min_select,
        max_select: original.max_select,
        sort_order: start + index,
        shared_group_id: sharedGroupId,
      })
      .returning("id")
      .executeTakeFirstOrThrow();
    const all = await trx
      .selectFrom("customization_options as o")
      .innerJoin("dishes as child", (join) => join.onRef("child.id", "=", "o.child_dish_id").onRef("child.merchant_id", "=", "o.merchant_id"))
      .select(["o.id", "o.child_dish_id", "o.price_delta", "o.is_default", "o.max_qty", "o.sort_order", "child.is_active"])
      .where("o.merchant_id", "=", actor.merchantId)
      .where("o.group_id", "=", sourceId)
      .where("child.deleted_at", "is", null)
      .execute();
    // Guests never see a switched-off option, so it is not copied; a group left unfillable would make the dish sold out.
    const options = all.filter((option) => option.is_active);
    if (options.length === 0) throw new MenuError(`Grup ${original.name} hanya berisi pilihan yang nonaktif.`);
    if (options.length < original.min_select) {
      throw new MenuError(`Grup ${original.name} wajib pilih ${original.min_select}, tapi pilihan yang aktif tinggal ${options.length}.`);
    }
    for (const option of options) {
      const copy = await trx
        .insertInto("customization_options")
        .values({
          merchant_id: actor.merchantId,
          group_id: group.id,
          child_dish_id: option.child_dish_id,
          price_delta: option.price_delta,
          is_default: option.is_default,
          max_qty: option.max_qty,
          sort_order: option.sort_order,
        })
        .returning("id")
        .executeTakeFirstOrThrow();
      const prices = await trx.selectFrom("option_price_overrides").select(["store_id", "channel", "price_delta"]).where("option_id", "=", option.id).execute();
      if (prices.length > 0) {
        await trx.insertInto("option_price_overrides").values(prices.map((price) => ({ ...price, option_id: copy.id }))).execute();
      }
      // Same option dish, same POS code: without it the next menu push stops at the copy (PosMappingError).
      // Only this merchant's integrations, so a mapping is never copied across merchants.
      const codes = await trx
        .selectFrom("external_mappings as m")
        .innerJoin("integrations as i", "i.id", "m.integration_id")
        .select(["m.integration_id", "m.external_id", "m.external_code", "m.send_as", "m.extra"])
        .where("i.merchant_id", "=", actor.merchantId)
        .where("m.entity_type", "=", "customization_option")
        .where("m.entity_id", "=", option.id)
        .execute();
      if (codes.length > 0) {
        await trx
          .insertInto("external_mappings")
          .values(codes.map((code) => ({ ...code, entity_type: "customization_option", entity_id: copy.id })))
          .execute();
      }
    }
    await audit(trx, actor, "customization_groups", group.id, undefined, { dishId, copiedFrom: sourceId, sharedGroupId, source });
  }
}

/**
 * Switches a new dish off at every branch but `storeId`, on each channel the branch has (enabled or
 * not, so a channel switched on later does not start selling it). Done once, when the dish is made.
 */
async function offElsewhere(trx: Transaction<DB>, actor: Actor, dishId: string, storeId: string): Promise<void> {
  const rows = await trx
    .selectFrom("store_channels as sc")
    .innerJoin("stores as s", "s.id", "sc.store_id")
    .select(["sc.store_id", "sc.channel"])
    .where("s.merchant_id", "=", actor.merchantId)
    .where("s.id", "!=", storeId)
    .where("s.deleted_at", "is", null)
    .execute();
  if (!rows.length) return;
  await trx
    .insertInto("store_dish_prices")
    .values(rows.map((row) => ({ store_id: row.store_id, dish_id: dishId, channel: row.channel, price: null, is_available: false })))
    .execute();
  await audit(trx, actor, "store_dish_prices", dishId, undefined, { source: "quick_add", shownAt: storeId, switchedOff: [...new Set(rows.map((row) => row.store_id))] });
}

/**
 * The active branches whose guests can order a dish: at least one enabled channel where it is not
 * switched off. For the screen after a quick add, which names them.
 */
export async function dishShownAt(db: Kysely<DB>, merchantId: string, dishId: string): Promise<{ id: string; name: string }[]> {
  return db
    .selectFrom("stores as s")
    .select(["s.id", "s.name"])
    .where("s.merchant_id", "=", merchantId)
    .where("s.is_active", "=", true)
    .where("s.deleted_at", "is", null)
    .where(({ exists, selectFrom }) =>
      exists(
        selectFrom("store_channels as sc")
          .select("sc.channel")
          .whereRef("sc.store_id", "=", "s.id")
          .where("sc.is_enabled", "=", true)
          .where((eb) =>
            eb.not(
              eb.exists(
                eb
                  .selectFrom("store_dish_prices as p")
                  .select("p.channel")
                  .whereRef("p.store_id", "=", "sc.store_id")
                  .whereRef("p.channel", "=", "sc.channel")
                  .where("p.dish_id", "=", dishId)
                  .where("p.is_available", "=", false),
              ),
            ),
          ),
      ),
    )
    .orderBy("s.name")
    .execute();
}

export interface QuickAddInput {
  name: string;
  basePrice: number;
  categoryIds: string[];
  /** A category to add and put the dish in, for a merchant whose menu has none that fits yet. */
  newCategoryName: string | null;
  /** Groups of other dishes to copy onto the new dish, in this order. */
  groupIds: string[];
  /** Whether the account may set guest prices (`menu.price`); without it a group with a priced option is refused. */
  canChangePrice: boolean;
  /** Already processed by `processDishPhoto`; null for a dish without a photo. */
  photo: ProcessedPhoto | null;
  tidy: boolean;
  /**
   * The branch the item is added at (R-STU-4-04): it shows there only, and every other branch gets it
   * switched off until staff switch it on. Null puts it on at every branch; only an account that
   * manages every branch may do that.
   */
  storeId?: string | null;
  /**
   * The form's own id, used as the new dish's id, so a second tap or a retry of the same form returns
   * the dish the first one made instead of adding it twice.
   */
  requestId?: string;
}

const ownedDish = (db: Kysely<DB>, merchantId: string, dishId: string) =>
  db.selectFrom("dishes").select("id").where("merchant_id", "=", merchantId).where("id", "=", dishId).executeTakeFirst();

/**
 * Adds a menu dish with its categories, copied customization groups and photo in one step. The photo
 * goes to storage first under the new dish's id and the rows are written in one transaction after; a
 * refused save removes the file again, so nothing is left half made.
 */
export async function quickAddDish(db: Kysely<DB>, storage: ObjectStorage | null, actor: Actor, input: QuickAddInput): Promise<string> {
  if (new Set(input.groupIds).size !== input.groupIds.length) throw new MenuError("Grup yang sama dipilih dua kali.");
  if (input.groupIds.length > QUICK_ADD_MAX_GROUPS) throw new MenuError(`Pilih paling banyak ${QUICK_ADD_MAX_GROUPS} grup.`);
  if (input.photo && !storage) throw new MenuError("Upload foto belum diaktifkan di server ini.");
  const dishId = input.requestId ?? randomUUID();
  if (input.requestId && (await ownedDish(db, actor.merchantId, dishId))) return dishId;
  const storeId = input.storeId ?? null;
  const allowed = await accessibleStoreIds(db, actor.merchantId, actor.membershipId);
  if (storeId === null && allowed) throw new MenuError("Pilih cabang tempat item ini tampil.");
  if (storeId !== null) {
    const store = await db
      .selectFrom("stores")
      .select("id")
      .where("merchant_id", "=", actor.merchantId)
      .where("id", "=", storeId)
      .where("deleted_at", "is", null)
      .executeTakeFirst();
    if (!store || (allowed && !allowed.has(storeId))) throw new MenuError("Cabang tidak ditemukan. Muat ulang halaman.");
  }
  let stored: StoredDishPhoto | null = null;
  if (input.photo && storage) stored = await putDishPhoto(storage, actor.merchantId, dishId, input.photo);
  try {
    return await db.transaction().execute(async (trx) => {
      const categoryIds = input.newCategoryName ? [...input.categoryIds, await insertCategory(trx, actor, input.newCategoryName)] : input.categoryIds;
      await insertDish(
        trx,
        actor,
        { name: input.name, description: null, kind: "item", basePrice: input.basePrice, sku: null, plu: null, isActive: true },
        categoryIds,
        dishId,
      );
      await copyGroups(trx, actor, dishId, input.groupIds, "quick_add", { canChangePrice: input.canChangePrice });
      if (storeId !== null) await offElsewhere(trx, actor, dishId, storeId);
      if (stored) await insertDishPhotoRow(trx, actor, dishId, stored, { tidy: input.tidy });
      return dishId;
    });
  } catch (error) {
    if (stored && storage) await removeDishPhotoFiles(storage, stored);
    if (error instanceof MenuError) throw error;
    // Two taps that both got past the check above: the second one finds the first one's dish.
    const pg = error as { code?: string; constraint?: string };
    if (input.requestId && pg.code === "23505" && pg.constraint === "dishes_pkey") {
      if (await ownedDish(db, actor.merchantId, dishId)) return dishId;
      throw new MenuError("Form ini sudah kedaluwarsa. Muat ulang halaman.");
    }
    friendlyDbError(error);
  }
}

/** "Pakai grup yang sudah ada" in the dish editor: copies groups of other dishes after the dish's own. */
export async function copyGroupsToDish(
  db: Kysely<DB>,
  actor: Actor,
  dishId: string,
  groupIds: string[],
  { canChangePrice }: { canChangePrice: boolean },
): Promise<void> {
  if (groupIds.length === 0) throw new MenuError("Pilih grup yang mau dipakai.");
  if (new Set(groupIds).size !== groupIds.length) throw new MenuError("Grup yang sama dipilih dua kali.");
  if (groupIds.length > QUICK_ADD_MAX_GROUPS) throw new MenuError(`Pilih paling banyak ${QUICK_ADD_MAX_GROUPS} grup.`);
  try {
    await db.transaction().execute(async (trx) => {
      const dish = await trx
        .selectFrom("dishes")
        .select("id")
        .where("merchant_id", "=", actor.merchantId)
        .where("id", "=", dishId)
        .where("deleted_at", "is", null)
        .forUpdate()
        .executeTakeFirst();
      if (!dish) throw new MenuError("Item menu tidak ditemukan.");
      await copyGroups(trx, actor, dishId, groupIds, "studio_reuse", { canChangePrice });
    });
  } catch (error) {
    if (error instanceof MenuError) throw error;
    friendlyDbError(error);
  }
}

/** The category of the menu item added last, which quick add picks for the next one. */
export async function lastUsedCategoryId(db: Kysely<DB>, merchantId: string): Promise<string | null> {
  const row = await db
    .selectFrom("category_dishes as cd")
    .innerJoin("dishes as d", "d.id", "cd.dish_id")
    .innerJoin("categories as c", (join) => join.onRef("c.id", "=", "cd.category_id").onRef("c.merchant_id", "=", "d.merchant_id"))
    .select("cd.category_id")
    .where("d.merchant_id", "=", merchantId)
    .where("d.kind", "=", "item")
    .where("d.deleted_at", "is", null)
    .orderBy("d.created_at", "desc")
    .orderBy("cd.sort_order", "desc")
    .limit(1)
    .executeTakeFirst();
  return row?.category_id ?? null;
}

/** "Batalkan, sembunyikan lagi" after a quick add: the item stays saved but guests no longer see it. */
export async function hideDish(db: Kysely<DB>, actor: Actor, dishId: string): Promise<void> {
  await db.transaction().execute(async (trx) => {
    const dish = await trx
      .selectFrom("dishes")
      .select("is_active")
      .where("merchant_id", "=", actor.merchantId)
      .where("id", "=", dishId)
      .where("deleted_at", "is", null)
      .forUpdate()
      .executeTakeFirst();
    if (!dish) throw new MenuError("Menu tidak ditemukan.");
    // A second tap finds it hidden already: nothing changed, so nothing is written to the audit log.
    if (!dish.is_active) return;
    await trx.updateTable("dishes").set({ is_active: false }).where("merchant_id", "=", actor.merchantId).where("id", "=", dishId).execute();
    await audit(trx, actor, "dishes", dishId, { is_active: true }, { is_active: false, source: "quick_add_undo" });
  });
}

export type NewItemPosState = "sent" | "waiting" | "retrying" | "not_sent" | "off";

/**
 * Whether a just-added item has reached each store's POS. Adding an item queues no menu push (staff
 * send the menu from the store page), so this only reports the latest push against the item's
 * creation time: sent after it, queued or retrying after it, or nothing since. An item the menu push
 * leaves out at that store (switched off for the integration's price channel) is "off", whatever the
 * push did, so the card never claims a delivery the payload did not carry.
 */
export async function newItemPosStatus(
  db: Kysely<DB>,
  merchantId: string,
  dishId: string,
): Promise<{ storeId: string; storeName: string; provider: string; state: NewItemPosState }[]> {
  const dish = await db.selectFrom("dishes").select("created_at").where("merchant_id", "=", merchantId).where("id", "=", dishId).executeTakeFirst();
  if (!dish) return [];
  const created = new Date(dish.created_at);
  // Two queries for any number of stores: the POS integrations, then the latest menu push per store.
  const [stores, integrations] = await Promise.all([
    db.selectFrom("stores").select(["id", "name"]).where("merchant_id", "=", merchantId).where("is_active", "=", true).orderBy("name").execute(),
    db
      .selectFrom("integrations as i")
      .innerJoin("integration_providers as p", "p.code", "i.provider_code")
      .select(["i.id", "i.store_id", "i.config", "p.name"])
      .where("i.merchant_id", "=", merchantId)
      .where("p.category", "=", "pos")
      .where("i.status", "=", "active")
      .orderBy("i.created_at")
      .orderBy("i.id")
      .execute(),
  ]);
  // A store's own POS wins over the merchant-wide one, as in findPosIntegration.
  const merchantWide = integrations.find((i) => i.store_id === null);
  const served = stores.flatMap((store) => {
    const integration = integrations.find((i) => i.store_id === store.id) ?? merchantWide;
    return integration ? [{ store, integration }] : [];
  });
  if (served.length === 0) return [];
  // The same rule loadPosMenu applies: a row with is_available = false for the push's price channel.
  const switchedOff = await db
    .selectFrom("store_dish_prices as sp")
    .innerJoin("stores as s", "s.id", "sp.store_id")
    .select(["sp.store_id", "sp.channel"])
    .where("s.merchant_id", "=", merchantId)
    .where("sp.dish_id", "=", dishId)
    .where("sp.is_available", "=", false)
    .execute();
  const channelOf = (config: unknown) => {
    try {
      return posPriceChannelOf(config);
    } catch {
      return DEFAULT_PRICE_CHANNEL;
    }
  };
  const pushes = await db
    .selectFrom("integration_jobs as j")
    .innerJoin("integrations as i", "i.id", "j.integration_id")
    .distinctOn(["j.integration_id", "j.entity_id"])
    .select(["j.integration_id", "j.entity_id", "j.status", "j.created_at"])
    .where("i.merchant_id", "=", merchantId)
    .where("j.integration_id", "in", [...new Set(served.map((s) => s.integration.id))])
    .where("j.entity_type", "=", "store")
    .where("j.entity_id", "in", served.map((s) => s.store.id))
    .where("j.action", "=", PUSH_MENU)
    .orderBy("j.integration_id")
    .orderBy("j.entity_id")
    .orderBy("j.created_at", "desc")
    .orderBy("j.id", "desc")
    .execute();
  return served.map(({ store, integration }) => {
    const channel = channelOf(integration.config);
    if (switchedOff.some((row) => row.store_id === store.id && row.channel === channel)) {
      return { storeId: store.id, storeName: store.name, provider: integration.name, state: "off" as const };
    }
    const push = pushes.find((j) => j.integration_id === integration.id && j.entity_id === store.id);
    const after = push !== undefined && new Date(push.created_at) >= created;
    const state: NewItemPosState = !after
      ? "not_sent"
      : push.status === "succeeded"
        ? "sent"
        : push.status === "failed"
          ? "retrying"
          : push.status === "dead"
            ? "not_sent"
            : "waiting";
    return { storeId: store.id, storeName: store.name, provider: integration.name, state };
  });
}
