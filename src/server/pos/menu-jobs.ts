// ESB: dihapus permanen nanti
import { sql, type Kysely } from "kysely";
import type { DB } from "@/server/db/types";
import { accessibleStoreIds } from "@/server/stores/access";
import { captureServerError, systemActor, trackServer } from "@/server/telemetry/posthog";
import { DEFAULT_PRICE_CHANNEL, PosConfigError, ignoredConfigKeys, posPriceChannelOf, posTargetFor, type PosMode } from "./factory";
import { flattenMenu, type MenuDishNode, type MenuGroupNode } from "./flatten";
import {
  MAX_ATTEMPTS,
  menuPushTimeoutMs,
  runLeaseMs,
  after,
  backoffMs,
  clock,
  dueJobIds,
  dueNow,
  failureOutcome,
  scrubbedError,
  findPosIntegration,
  jobAudit,
  loadPosMappings,
  withTimeout,
  type JobOutcome,
} from "./jobs";
import { PosError, PosMappingError, type PosAdapter, type PosMappings, type PosMenuPush } from "./types";

/*
 * Sending a store's menu to its POS (ADR-007: the platform owns the menu; the POS gets a flattened copy).
 *
 * One `integration_jobs` row per push: action `push_menu`, entity `store`. The menu is read when the
 * job runs, not when it is queued, so a push always carries the menu as it is then. A store has at
 * most one queued push: asking again while one waits brings that one forward instead of adding
 * another. Pushes for one store never run side by side, so an older menu cannot land after a newer
 * one. Failures retry with the same backoff as order pushes; a missing POS code stops at once and
 * names what is missing. Menu pushes never change an order.
 */

export const PUSH_MENU = "push_menu";

/*
 * ASSUMPTION: ESB holds one price per branch item. Prices in Servana can differ per channel, so the
 * menu carries the store's price for one channel (or the dish's base price): the integration's
 * `config.price_channel`, dine-in by default (factory.ts). Orders always carry their own unit prices.
 * Revisit once ESB says how it models channel prices.
 */

/** Deepest customization level read; deeper (or looping) choices are left out of the POS menu. */
const MAX_MENU_DEPTH = 6;

/** Serialises enqueueing and claiming of one store's menu pushes. */
const lockStoreMenu = (db: Kysely<DB>, integrationId: string, storeId: string) =>
  sql`select pg_advisory_xact_lock(hashtextextended(${`pos_menu:${integrationId}:${storeId}`}, 0))`.execute(db);

export class MenuPushError extends Error {}

const SUPERSEDED = "superseded by a newer menu push for this store";

/** The store has no dish to send; a push of an empty menu would read as a healthy one. */
export class EmptyMenuError extends PosError {
  constructor(storeId: string) {
    super(`store ${storeId} has no active, available dish in a category; nothing was sent`, false);
    this.name = "EmptyMenuError";
  }
}

/**
 * Queues a menu push for a store of the actor's merchant and returns the job id, or null when the
 * store has no active POS. A push already waiting (queued, or failed and due for a retry) is brought
 * forward and returned instead, and any older waiting one is dropped, so a store has at most one.
 * A push that is running does not count as waiting: it may have read the menu before the change
 * that made staff ask again, so one push is queued behind it (and runs once it is done).
 */
export async function enqueueMenuPush(
  db: Kysely<DB>,
  actor: { merchantId: string; membershipId: string | null },
  storeId: string,
): Promise<string | null> {
  const store = await db
    .selectFrom("stores")
    .select("id")
    .where("id", "=", storeId)
    .where("merchant_id", "=", actor.merchantId)
    .where("deleted_at", "is", null)
    .executeTakeFirst();
  const allowed = await accessibleStoreIds(db, actor.merchantId, actor.membershipId);
  if (!store || (allowed && !allowed.has(store.id))) throw new MenuPushError("Toko tidak ditemukan.");
  const integration = await findPosIntegration(db, actor.merchantId, storeId);
  if (!integration) return null;

  return db.transaction().execute(async (trx) => {
    await lockStoreMenu(trx, integration.id, storeId);
    const waiting = await trx
      .selectFrom("integration_jobs")
      .select("id")
      .where("integration_id", "=", integration.id)
      .where("entity_type", "=", "store")
      .where("entity_id", "=", storeId)
      .where("action", "=", PUSH_MENU)
      .where("status", "in", ["queued", "failed"])
      .orderBy("created_at", "desc")
      .orderBy("id", "desc")
      .execute();
    if (waiting.length > 0) {
      const [newest, ...older] = waiting.map((row) => row.id);
      if (older.length > 0) {
        await trx.updateTable("integration_jobs").set({ status: "dead", last_error: SUPERSEDED, lease_expires_at: null }).where("id", "in", older).execute();
      }
      await trx
        .updateTable("integration_jobs")
        .set({ status: "queued", attempts: 0, next_run_at: sql<Date>`now()`, last_error: null, lease_expires_at: null })
        .where("id", "=", newest)
        .execute();
      return newest;
    }
    const job = await trx
      .insertInto("integration_jobs")
      .values({ integration_id: integration.id, entity_type: "store", entity_id: storeId, action: PUSH_MENU })
      .returning("id")
      .executeTakeFirstOrThrow();
    return job.id;
  });
}

/**
 * The store's menu as the POS receives it: every active dish in a category, with its customizations,
 * priced for `priceChannel`. A dish or add-on the store does not sell (`store_dish_not_sold`, #421), or
 * has switched off for that channel (`store_dish_prices.is_available = false`), is left out; those are
 * the only availability rules applied.
 * Stock sold-out, dish schedules and the guest menu's "hide or grey out" setting are not: the POS
 * menu is the store's catalogue, and ESB's availability model is not known yet (docs/INTEGRATIONS.md).
 */
export async function loadPosMenu(
  db: Kysely<DB>,
  merchantId: string,
  storeId: string,
  priceChannel: string = DEFAULT_PRICE_CHANNEL,
): Promise<MenuDishNode[]> {
  const itemRows = await db
    .selectFrom("dishes as d")
    .innerJoin("category_dishes as cd", "cd.dish_id", "d.id")
    .innerJoin("categories as c", "c.id", "cd.category_id")
    .leftJoin("store_dish_prices as sp", (join) =>
      join.onRef("sp.dish_id", "=", "d.id").on("sp.store_id", "=", storeId).on("sp.channel", "=", priceChannel),
    )
    .select("d.id")
    .where("d.merchant_id", "=", merchantId)
    .where("c.merchant_id", "=", merchantId)
    .where("d.kind", "=", "item")
    .where("d.is_active", "=", true)
    .where("d.deleted_at", "is", null)
    .where((eb) => eb.or([eb("sp.is_available", "is", null), eb("sp.is_available", "=", true)]))
    .where(({ not, exists, selectFrom }) =>
      not(exists(selectFrom("store_dish_not_sold as ns").select("ns.dish_id").whereRef("ns.dish_id", "=", "d.id").where("ns.store_id", "=", storeId))),
    )
    .orderBy("c.sort_order")
    .orderBy("c.name")
    .orderBy("cd.sort_order")
    .orderBy("d.name")
    .execute();
  const itemIds = [...new Set(itemRows.map((row) => row.id))];
  if (itemIds.length === 0) return [];

  // Walk the customization tree level by level, reading every dish that appears in it once.
  const dishIds = new Set(itemIds);
  const groups: { id: string; parent_dish_id: string; name: string; min_select: number; max_select: number }[] = [];
  const options: { id: string; group_id: string; child_dish_id: string; price_delta: string | number }[] = [];
  let frontier = itemIds;
  for (let depth = 0; depth < MAX_MENU_DEPTH && frontier.length > 0; depth++) {
    const levelGroups = await db
      .selectFrom("customization_groups")
      .select(["id", "parent_dish_id", "name", "min_select", "max_select"])
      .where("merchant_id", "=", merchantId)
      .where("parent_dish_id", "in", frontier)
      .orderBy("sort_order")
      .orderBy("name")
      .execute();
    if (levelGroups.length === 0) break;
    const levelOptions = await db
      .selectFrom("customization_options as o")
      .innerJoin("dishes as child", "child.id", "o.child_dish_id")
      // An add-on switched off at this store for the channel is left out, as on the guest menu (order/menu.ts).
      .leftJoin("store_dish_prices as cp", (join) =>
        join.onRef("cp.dish_id", "=", "child.id").on("cp.store_id", "=", storeId).on("cp.channel", "=", priceChannel),
      )
      .select(["o.id", "o.group_id", "o.child_dish_id", "o.price_delta"])
      .where((eb) => eb.or([eb("cp.is_available", "is", null), eb("cp.is_available", "=", true)]))
      .where(({ not, exists, selectFrom }) =>
        not(exists(selectFrom("store_dish_not_sold as ns").select("ns.dish_id").whereRef("ns.dish_id", "=", "child.id").where("ns.store_id", "=", storeId))),
      )
      .where("o.merchant_id", "=", merchantId)
      .where("child.merchant_id", "=", merchantId)
      .where("o.group_id", "in", levelGroups.map((group) => group.id))
      .where("child.is_active", "=", true)
      .where("child.deleted_at", "is", null)
      .orderBy("o.sort_order")
      .orderBy("child.name")
      .execute();
    groups.push(...levelGroups);
    options.push(...levelOptions);
    frontier = [...new Set(levelOptions.map((option) => option.child_dish_id))].filter((id) => !dishIds.has(id));
    frontier.forEach((id) => dishIds.add(id));
  }

  const ids = [...dishIds];
  const [dishRows, prices, overrides] = await Promise.all([
    db.selectFrom("dishes").select(["id", "name", "base_price"]).where("merchant_id", "=", merchantId).where("id", "in", ids).execute(),
    db
      .selectFrom("store_dish_prices as p")
      .innerJoin("stores as s", "s.id", "p.store_id")
      .select(["p.dish_id", "p.price"])
      .where("s.merchant_id", "=", merchantId)
      .where("p.store_id", "=", storeId)
      .where("p.channel", "=", priceChannel)
      .where("p.dish_id", "in", ids)
      .execute(),
    options.length
      ? db
          .selectFrom("option_price_overrides as po")
          .innerJoin("customization_options as o", "o.id", "po.option_id")
          .select(["po.option_id", "po.store_id", "po.channel", "po.price_delta"])
          .where("o.merchant_id", "=", merchantId)
          .where("po.option_id", "in", options.map((option) => option.id))
          .where((eb) => eb.or([eb("po.store_id", "is", null), eb("po.store_id", "=", storeId)]))
          .where((eb) => eb.or([eb("po.channel", "is", null), eb("po.channel", "=", priceChannel)]))
          .execute()
      : Promise.resolve([]),
  ]);

  const dishById = new Map(dishRows.map((row) => [row.id, row]));
  const priceById = new Map(prices.filter((row) => row.price !== null).map((row) => [row.dish_id, Number(row.price)]));
  // The most specific override wins, as on the guest menu: store and channel, then store, then channel.
  const deltaFor = new Map<string, { rank: number; delta: number }>();
  for (const row of overrides) {
    const rank = (row.store_id ? 2 : 0) + (row.channel ? 1 : 0);
    const current = deltaFor.get(row.option_id);
    if (!current || rank > current.rank) deltaFor.set(row.option_id, { rank, delta: Number(row.price_delta) });
  }
  const groupsByDish = new Map<string, typeof groups>();
  for (const group of groups) groupsByDish.set(group.parent_dish_id, [...(groupsByDish.get(group.parent_dish_id) ?? []), group]);
  const optionsByGroup = new Map<string, typeof options>();
  for (const option of options) optionsByGroup.set(option.group_id, [...(optionsByGroup.get(option.group_id) ?? []), option]);

  // `path` holds the dishes above this one, so a customization that loops back to its own dish stops.
  const node = (dishId: string, path: string[]): MenuDishNode => {
    const dish = dishById.get(dishId)!;
    const nested = path.length < MAX_MENU_DEPTH ? (groupsByDish.get(dishId) ?? []) : [];
    const groupNodes: MenuGroupNode[] = nested.map((group) => ({
      id: group.id,
      name: group.name,
      minSelect: group.min_select,
      maxSelect: group.max_select,
      options: (optionsByGroup.get(group.id) ?? [])
        .filter((option) => dishById.has(option.child_dish_id) && !path.includes(option.child_dish_id) && option.child_dish_id !== dishId)
        .map((option) => ({
          id: option.id,
          priceDelta: deltaFor.get(option.id)?.delta ?? Number(option.price_delta),
          dish: node(option.child_dish_id, [...path, dishId]),
        })),
    }));
    return { id: dish.id, name: dish.name, basePrice: priceById.get(dish.id) ?? Number(dish.base_price), groups: groupNodes };
  };
  return itemIds.map((id) => node(id, []));
}

async function loadMenuPush(db: Kysely<DB>, integrationId: string, storeId: string, mappings: PosMappings) {
  const integration = await db
    .selectFrom("integrations")
    .select(["merchant_id", "store_id", "config"])
    .where("id", "=", integrationId)
    .executeTakeFirstOrThrow();
  let priceChannel: string;
  try {
    priceChannel = posPriceChannelOf(integration.config);
  } catch (error) {
    // The runner holds a misconfigured integration before this; a direct call must not retry it.
    if (error instanceof PosConfigError) throw new PosError(error.message, false);
    throw error;
  }
  const store = await db
    .selectFrom("stores")
    .select(["id", "merchant_id"])
    .where("id", "=", storeId)
    .where("merchant_id", "=", integration.merchant_id)
    .executeTakeFirst();
  // A job for another merchant's store, or a store the integration does not cover, is never sent.
  if (!store || (integration.store_id && integration.store_id !== storeId)) {
    throw new PosError(`store ${storeId} is not covered by integration ${integrationId}`, false);
  }
  const dishes = await loadPosMenu(db, store.merchant_id, storeId, priceChannel);
  const storeCode = mappings.stores.get(storeId)?.code;
  let flat: ReturnType<typeof flattenMenu>;
  try {
    flat = flattenMenu(dishes, mappings);
  } catch (error) {
    if (error instanceof PosMappingError && !storeCode) throw new PosMappingError([`store (${storeId})`, ...error.missing]);
    throw error;
  }
  if (!storeCode) throw new PosMappingError([`store (${storeId})`]);
  if (flat.items.length === 0) throw new EmptyMenuError(storeId);
  const push: PosMenuPush = { storeId, storeCode, items: flat.items };
  return { push, warnings: flat.warnings, merchantId: store.merchant_id };
}

/**
 * Runs one push_menu job if it is due and no other push for the same store is running. Safe to call
 * from several workers: only one claims it.
 */
export async function runMenuPushJob(
  db: Kysely<DB>,
  jobId: string,
  adapter: PosAdapter,
  now?: Date,
  timeoutMs: number = menuPushTimeoutMs(adapter),
): Promise<JobOutcome> {
  const job = await db.transaction().execute(async (trx) => {
    const row = await trx
      .selectFrom("integration_jobs")
      .select(["integration_id", "entity_id"])
      .where("id", "=", jobId)
      .where("action", "=", PUSH_MENU)
      .executeTakeFirst();
    if (!row) return undefined;
    await lockStoreMenu(trx, row.integration_id, row.entity_id);
    // A newer push for the store exists (this one failed while a newer one was queued behind it):
    // that one reads the menu no earlier than this one would, so this one is dropped rather than
    // sending the menu twice.
    const newer = await trx
      .selectFrom("integration_jobs as other")
      .innerJoin("integration_jobs as self", (join) => join.on("self.id", "=", jobId))
      .select("other.id")
      .where("other.integration_id", "=", row.integration_id)
      .where("other.entity_type", "=", "store")
      .where("other.entity_id", "=", row.entity_id)
      .where("other.action", "=", PUSH_MENU)
      .where("other.id", "!=", jobId)
      .where("other.status", "!=", "dead")
      .where("self.status", "in", ["queued", "failed"])
      .whereRef("other.created_at", ">", "self.created_at")
      .executeTakeFirst();
    if (newer) {
      await trx.updateTable("integration_jobs").set({ status: "dead", last_error: SUPERSEDED }).where("id", "=", jobId).execute();
      return undefined;
    }
    const busy = await trx
      .selectFrom("integration_jobs")
      .select("id")
      .where("integration_id", "=", row.integration_id)
      .where("entity_type", "=", "store")
      .where("entity_id", "=", row.entity_id)
      .where("action", "=", PUSH_MENU)
      .where("id", "!=", jobId)
      .where("status", "=", "running")
      .where("lease_expires_at", ">", clock(now))
      .executeTakeFirst();
    if (busy) return undefined;
    return trx
      .updateTable("integration_jobs")
      .set((eb) => ({ status: "running", attempts: eb("attempts", "+", 1), lease_expires_at: after(now, runLeaseMs(adapter)) }))
      .where("id", "=", jobId)
      .where("action", "=", PUSH_MENU)
      .where(dueNow(now))
      .returning(["id", "integration_id", "entity_id", "attempts"])
      .executeTakeFirst();
  });
  if (!job) return "skipped";

  let payload: Awaited<ReturnType<typeof loadMenuPush>> | null = null;
  const actor = () => ({ ...systemActor("pos"), merchantId: payload?.merchantId ?? null, storeId: job.entity_id });
  try {
    payload = await loadMenuPush(db, job.integration_id, job.entity_id, await loadPosMappings(db, job.integration_id));
    const receipt = await withTimeout(adapter.pushMenu(payload.push), timeoutMs);
    await db
      .updateTable("integration_jobs")
      .set({
        status: "succeeded",
        lease_expires_at: null,
        external_ref: receipt.externalRef,
        // The row has no finished-at column; Studio shows when the menu went out from here.
        ...jobAudit(adapter, payload.push, { ...receipt, warnings: payload.warnings, pushedAt: new Date().toISOString() }),
        last_error: null,
      })
      .where("id", "=", job.id)
      .execute();
    trackServer(
      "pos.menu_pushed",
      { provider: adapter.provider, attempt: job.attempts, item_count: receipt.itemCount, warning_count: payload.warnings.length },
      actor(),
    );
    return "succeeded";
  } catch (raw) {
    const error = scrubbedError(adapter, raw);
    const retryable = error instanceof PosError ? error.retryable : true;
    const dead = !retryable || job.attempts >= MAX_ATTEMPTS;
    await db
      .updateTable("integration_jobs")
      .set({
        status: dead ? "dead" : "failed",
        lease_expires_at: null,
        next_run_at: after(now, backoffMs(job.attempts)),
        ...jobAudit(adapter, payload?.push ?? null, failureOutcome(error)),
        last_error: error.message,
      })
      .where("id", "=", job.id)
      .execute();
    trackServer("pos.menu_push_failed", { provider: adapter.provider, attempt: job.attempts, retryable, gave_up: dead }, actor());
    // A missing code or an empty menu is for staff to fix in Studio, not an error to report.
    if (dead && !(raw instanceof PosMappingError) && !(raw instanceof EmptyMenuError)) {
      captureServerError(error, { service: "pos", tags: { provider: adapter.provider, store_id: job.entity_id, attempt: job.attempts } });
    }
    return dead ? "dead" : "retry";
  }
}

/** Ids of push_menu jobs that are due, in turns across integrations (`dueJobIds`), for a worker loop. */
export const dueMenuJobs = (db: Kysely<DB>, now?: Date, limit = 20, integrationIds?: string[]): Promise<string[]> =>
  dueJobIds(db, PUSH_MENU, now, limit, integrationIds);

export interface MenuPushStatus {
  status: string;
  attempts: number;
  createdAt: Date;
  /** When the POS accepted it; null unless it succeeded. */
  pushedAt: Date | null;
  nextRunAt: Date;
  lastError: string | null;
  itemCount: number | null;
  warnings: string[];
}

/** The latest menu push to one integration for a store of the merchant, for Studio. */
export async function latestMenuPush(
  db: Kysely<DB>,
  merchantId: string,
  storeId: string,
  integrationId: string,
): Promise<MenuPushStatus | null> {
  const row = await db
    .selectFrom("integration_jobs as j")
    .innerJoin("integrations as i", "i.id", "j.integration_id")
    .select(["j.status", "j.attempts", "j.created_at", "j.next_run_at", "j.last_error", "j.response"])
    .where("i.merchant_id", "=", merchantId)
    .where("i.id", "=", integrationId)
    .where("j.entity_type", "=", "store")
    .where("j.entity_id", "=", storeId)
    .where("j.action", "=", PUSH_MENU)
    .orderBy("j.created_at", "desc")
    .orderBy("j.id", "desc")
    .executeTakeFirst();
  if (!row) return null;
  const outcome = (row.response as { outcome?: { itemCount?: unknown; warnings?: unknown; pushedAt?: unknown } } | null)?.outcome;
  const pushedAt = row.status === "succeeded" && typeof outcome?.pushedAt === "string" ? new Date(outcome.pushedAt) : null;
  return {
    status: row.status,
    attempts: row.attempts,
    createdAt: new Date(row.created_at),
    pushedAt: pushedAt && !Number.isNaN(pushedAt.getTime()) ? pushedAt : null,
    nextRunAt: new Date(row.next_run_at),
    lastError: row.last_error,
    itemCount: typeof outcome?.itemCount === "number" ? outcome.itemCount : null,
    warnings: Array.isArray(outcome?.warnings) ? outcome.warnings.filter((w): w is string => typeof w === "string") : [],
  };
}

export interface StorePosPanel {
  providerName: string;
  /** "fixture" until the integration is set up to reach the real POS; null when its config is not valid. */
  mode: PosMode | null;
  /** Why the config is not valid (its jobs are held); null when it is. */
  configError: string | null;
  /** Config keys that are not used and were ignored; nothing is held for them. */
  ignoredConfigKeys: string[];
  /** The channel whose store prices the menu push carries, and whether this store has it switched on. */
  priceChannel: string;
  priceChannelEnabled: boolean;
  latestMenuPush: MenuPushStatus | null;
}

/** What Studio shows about a store's POS: which one, whether it is live, its price channel and the latest menu push. */
export async function storePosPanel(
  db: Kysely<DB>,
  merchantId: string,
  storeId: string,
  env: NodeJS.ProcessEnv = process.env,
): Promise<StorePosPanel | null> {
  const found = await findPosIntegration(db, merchantId, storeId);
  if (!found) return null;
  const integration = await db
    .selectFrom("integrations as i")
    .innerJoin("integration_providers as p", "p.code", "i.provider_code")
    .select(["i.id", "i.provider_code", "i.config", "i.credentials_ref", "p.capabilities", "p.name"])
    .where("i.id", "=", found.id)
    .where("i.merchant_id", "=", merchantId)
    .executeTakeFirstOrThrow();
  let mode: PosMode | null = null;
  let priceChannel = DEFAULT_PRICE_CHANNEL;
  let configError: string | null = null;
  let ignoredKeys: string[] = [];
  try {
    // The same checks the runner makes before it takes the integration's jobs, so Studio never says
    // "Tersambung" for an integration whose pushes are held (a live one with no base URL or token).
    mode = posTargetFor(integration, env).mode;
    ignoredKeys = ignoredConfigKeys(integration.config);
    priceChannel = posPriceChannelOf(integration.config);
  } catch (error) {
    if (!(error instanceof PosConfigError)) throw error;
    configError = error.message;
  }
  const channel = await db
    .selectFrom("store_channels as sc")
    .innerJoin("stores as s", "s.id", "sc.store_id")
    .select("sc.is_enabled")
    .where("s.merchant_id", "=", merchantId)
    .where("sc.store_id", "=", storeId)
    .where("sc.channel", "=", priceChannel)
    .executeTakeFirst();
  return {
    providerName: integration.name,
    mode,
    configError,
    ignoredConfigKeys: ignoredKeys,
    priceChannel,
    priceChannelEnabled: channel?.is_enabled === true,
    latestMenuPush: await latestMenuPush(db, merchantId, storeId, found.id),
  };
}
