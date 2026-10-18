import { randomUUID } from "node:crypto";
import { gunzipSync, gzipSync } from "node:zlib";
import { type Kysely, sql } from "kysely";
import { hashPassword, passwordProblem } from "@/server/auth/password";
import { normalizeEmail } from "@/server/auth/policy";
import type { DB } from "@/server/db/types";
import { seedMerchant } from "@/server/onboarding/service";
import type { ObjectStorage } from "@/server/storage/object-storage";

/**
 * A merchant's menu as captured from its ESB web ordering (`db/seeds/nostro-esb.json`), with the
 * accounts to create. Prices are integer rupiah; `prices` holds each store's own price, and a store
 * missing from it does not sell the dish.
 */
export interface EsbMenuSeed {
  merchant: { name: string; slug: string; primary: string };
  accounts: {
    platformAdmin: { email: string; name: string };
    brand: { email: string; name: string };
    /** Store code → the email of that store's login. */
    stores: Record<string, string>;
  };
  stores: {
    code: string;
    name: string;
    address: string;
    phone: string;
    lat: number;
    lng: number;
    hours: { startTime: string; endTime: string } | null;
    banner: string | null;
  }[];
  categories: { name: string; dishes: string[] }[];
  dishes: {
    esbId: number;
    name: string;
    description: string | null;
    image: string | null;
    basePrice: number;
    /** Store code → that store's price, and whether ESB showed the dish sold out there. */
    prices: Record<string, { price: number; soldOut?: boolean }>;
  }[];
}

export interface SeededEsbMenu {
  merchantId: string;
  storeIds: Record<string, string>;
  /** ESB menu id → dish id. */
  dishIds: Record<string, string>;
}

/** Tables the migrations fill with reference rows; every other table holds merchant or account data. */
export const REFERENCE_TABLES = new Set(["schema_migrations", "channels", "payment_methods", "integration_providers", "permissions"]);

const CHANNELS = ["dine_in", "takeaway"] as const;

/** Checks the seed before anything is deleted, so a broken file cannot leave an empty database. */
export function checkEsbMenuSeed(seed: EsbMenuSeed): void {
  const codes = new Set(seed.stores.map((store) => store.code));
  if (!seed.stores.length || codes.size !== seed.stores.length) throw new Error("Seed needs stores with unique codes.");
  for (const code of Object.keys(seed.accounts.stores)) if (!codes.has(code)) throw new Error(`Account for unknown store ${code}.`);
  const dishes = new Set(seed.dishes.map((dish) => String(dish.esbId)));
  if (dishes.size !== seed.dishes.length) throw new Error("Seed has a repeated ESB menu id.");
  for (const dish of seed.dishes) {
    const prices = [dish.basePrice, ...Object.values(dish.prices).map((p) => p.price)];
    if (prices.some((price) => !Number.isSafeInteger(price) || price < 0)) throw new Error(`${dish.name}: prices must be whole rupiah.`);
    for (const code of Object.keys(dish.prices)) if (!codes.has(code)) throw new Error(`${dish.name}: price for unknown store ${code}.`);
  }
  for (const category of seed.categories) {
    for (const id of category.dishes) if (!dishes.has(id)) throw new Error(`${category.name}: unknown dish ${id}.`);
  }
}

/** The app's tables: every base table in the public schema. */
export async function listTables(db: Kysely<DB>): Promise<string[]> {
  const { rows } = await sql<{ tablename: string }>`SELECT tablename FROM pg_tables WHERE schemaname = 'public' ORDER BY tablename`.execute(db);
  return rows.map((row) => row.tablename);
}

/** A database copy: every row of every table, as gzipped JSON, with each table's row count. */
export interface DatabaseDump {
  body: Buffer;
  /** Table → row count, for every table in the copy (empty ones included). */
  counts: Record<string, number>;
}

/**
 * Values that JSON would not give back as they were are tagged on the way out: `bytea` comes from pg as
 * a Buffer and is kept as hex, and a json/jsonb object is wrapped so that whatever keys it holds are
 * never read as a tag. Reading decodes only these tags, never a value's shape.
 */
const BYTEA = "$bytea";
const JSON_VALUE = "$json";

function encodeValue(value: unknown): unknown {
  if (Buffer.isBuffer(value)) return { [BYTEA]: value.toString("hex") };
  if (value && typeof value === "object" && !Array.isArray(value) && !(value instanceof Date)) return { [JSON_VALUE]: value };
  return value;
}

function decodeValue(value: unknown): unknown {
  if (!value || typeof value !== "object" || Array.isArray(value)) return value;
  const tagged = value as Record<string, unknown>;
  if (typeof tagged[BYTEA] === "string") return Buffer.from(tagged[BYTEA], "hex");
  if (JSON_VALUE in tagged) return tagged[JSON_VALUE];
  return value;
}

/**
 * Every row of every table, read in one repeatable-read snapshot so the copy is consistent (no order
 * without its items), as gzipped JSON: the copy kept before a reset.
 */
export async function dumpDatabase(db: Kysely<DB>, now = new Date()): Promise<DatabaseDump> {
  return db
    .transaction()
    .setIsolationLevel("repeatable read")
    .execute(async (trx) => {
      await sql`SET TRANSACTION READ ONLY`.execute(trx);
      const tables: Record<string, Record<string, unknown>[]> = {};
      const counts: Record<string, number> = {};
      for (const name of await listTables(trx)) {
        const result = await sql<Record<string, unknown>>`SELECT * FROM ${sql.table(name)}`.execute(trx);
        tables[name] = result.rows.map((row) => Object.fromEntries(Object.entries(row).map(([column, value]) => [column, encodeValue(value)])));
        counts[name] = result.rows.length;
      }
      return { body: gzipSync(Buffer.from(JSON.stringify({ takenAt: now.toISOString(), tables }))), counts };
    });
}

/** Reads a copy made by `dumpDatabase` back into rows, with `bytea` values as Buffers again. */
export function readDump(body: Uint8Array): { takenAt: string; tables: Record<string, Record<string, unknown>[]> } {
  const parsed = JSON.parse(gunzipSync(body).toString("utf8")) as { takenAt: string; tables: Record<string, Record<string, unknown>[]> };
  for (const rows of Object.values(parsed.tables)) {
    for (const row of rows) for (const column of Object.keys(row)) row[column] = decodeValue(row[column]);
  }
  return parsed;
}

/** Throws unless `stored` parses as a copy with exactly the tables and row counts that were dumped. */
export function verifyDump(stored: Uint8Array, counts: Record<string, number>): void {
  const { tables } = readDump(stored);
  const expected = Object.keys(counts).sort();
  const actual = Object.keys(tables).sort();
  if (expected.join() !== actual.join()) throw new Error("The stored backup does not hold the same tables as the dump.");
  for (const name of expected) {
    if (tables[name].length !== counts[name]) throw new Error(`The stored backup has ${tables[name].length} rows in ${name}, expected ${counts[name]}.`);
  }
}

/**
 * Empties every merchant and account table, then creates the seed's merchant (with the same defaults as
 * sign-up), its stores, the accounts and the menu, in one transaction. Each store login gets the
 * "Manajer toko" role limited to its store; the brand login is the Owner; the platform admin has no
 * membership (ADR-033).
 */
export async function resetAndSeedEsbMenu(
  db: Kysely<DB>,
  seed: EsbMenuSeed,
  password: string,
  /** The tables in the backup taken just before; null only when the caller chose to run without one. */
  backedUp: string[] | null,
): Promise<SeededEsbMenu> {
  checkEsbMenuSeed(seed);
  const problem = passwordProblem(password);
  if (problem) throw new Error(problem);
  const passwordHash = await hashPassword(password);

  return db.transaction().execute(async (trx) => {
    const wipe = (await listTables(trx)).filter((name) => !REFERENCE_TABLES.has(name));
    // Nothing is emptied that the backup does not hold, such as a table created after it was taken.
    const missing = backedUp ? wipe.filter((name) => !backedUp.includes(name)) : [];
    if (missing.length) throw new Error(`Not in the backup: ${missing.join(", ")}; nothing was deleted.`);
    await sql`TRUNCATE ${sql.join(wipe.map((name) => sql.table(name)))} RESTART IDENTITY CASCADE`.execute(trx);

    const [first, ...others] = seed.stores;
    // The demo keeps paying per order, as the Nostro stores are set up on ESB.
    const seeded = await seedMerchant(trx, { name: seed.merchant.name, slug: seed.merchant.slug, storeName: first.name, storeCode: first.code, paymentTiming: "pay_per_order" });
    const merchantId = seeded.merchantId;
    await trx
      .insertInto("merchant_brand")
      .values({ merchant_id: merchantId, brand_name: seed.merchant.name, primary_color: seed.merchant.primary })
      .execute();
    // A dish a store does not sell is left off that store's menu, as on ESB.
    await trx.updateTable("merchant_settings").set({ sold_out_display: "hide" }).where("merchant_id", "=", merchantId).execute();

    const storeIds: Record<string, string> = { [first.code]: seeded.storeId };
    for (const store of others) {
      const { id } = await trx.insertInto("stores").values({ merchant_id: merchantId, code: store.code, name: store.name }).returning("id").executeTakeFirstOrThrow();
      // The same channels seedMerchant gives a merchant's first store.
      await trx
        .insertInto("store_channels")
        .values([
          { store_id: id, channel: "dine_in", payment_timing: "pay_per_order", dine_in_mode: "table_qr" },
          { store_id: id, channel: "takeaway", payment_timing: "pay_per_order" },
        ])
        .execute();
      storeIds[store.code] = id;
    }
    for (const store of seed.stores) {
      await trx
        .updateTable("stores")
        .set({ address: store.address, phone: store.phone, lat: String(store.lat), lng: String(store.lng) })
        .where("id", "=", storeIds[store.code])
        .execute();
      if (store.hours) {
        const { startTime, endTime } = store.hours;
        await trx
          .insertInto("store_hours")
          .values([1, 2, 3, 4, 5, 6, 7].map((day) => ({ store_id: storeIds[store.code], day_of_week: day, open_time: startTime, close_time: endTime })))
          .execute();
      }
    }

    const addUser = async (email: string, fullName: string, platformAdmin = false) =>
      (
        await trx
          .insertInto("users")
          .values({ email: normalizeEmail(email), full_name: fullName, password_hash: passwordHash, is_platform_admin: platformAdmin, password_changed_at: new Date() })
          .returning("id")
          .executeTakeFirstOrThrow()
      ).id;

    const adminId = await addUser(seed.accounts.platformAdmin.email, seed.accounts.platformAdmin.name, true);
    // The platform console lists who became an admin and how (ADR-033).
    await trx
      .insertInto("platform_audit_log")
      .values({ actor_user_id: null, action: "platform_admin_granted", target_user_id: adminId, detail: JSON.stringify({ via: "esb-menu-seed" }) })
      .execute();
    const ownerId = await addUser(seed.accounts.brand.email, seed.accounts.brand.name);
    await trx.insertInto("memberships").values({ user_id: ownerId, merchant_id: merchantId, role_id: seeded.ownerRoleId, status: "active" }).execute();
    const manager = await trx.selectFrom("roles").select("id").where("merchant_id", "=", merchantId).where("name", "=", "Manajer toko").executeTakeFirstOrThrow();
    for (const store of seed.stores) {
      const email = seed.accounts.stores[store.code];
      if (!email) continue;
      const userId = await addUser(email, store.name);
      const membership = await trx
        .insertInto("memberships")
        .values({ user_id: userId, merchant_id: merchantId, role_id: manager.id, status: "active" })
        .returning("id")
        .executeTakeFirstOrThrow();
      await trx.insertInto("membership_stores").values({ membership_id: membership.id, merchant_id: merchantId, store_id: storeIds[store.code] }).execute();
    }

    // Menu: the first store's price is the base price; another store's own price, a store that does not
    // sell the dish, or one where ESB shows it sold out, is a per-store row for both channels.
    const dishIds: Record<string, string> = {};
    for (const dish of seed.dishes) {
      const { id } = await trx
        .insertInto("dishes")
        .values({ merchant_id: merchantId, name: dish.name, description: dish.description, base_price: dish.basePrice, plu: String(dish.esbId) })
        .returning("id")
        .executeTakeFirstOrThrow();
      dishIds[String(dish.esbId)] = id;
      const rows = seed.stores.flatMap((store) => {
        const own = dish.prices[store.code];
        if (own && own.price === dish.basePrice && !own.soldOut) return [];
        return CHANNELS.map((channel) => ({
          store_id: storeIds[store.code],
          dish_id: id,
          channel,
          price: own && own.price !== dish.basePrice ? own.price : null,
          is_available: Boolean(own) && !own?.soldOut,
        }));
      });
      if (rows.length) await trx.insertInto("store_dish_prices").values(rows).execute();
    }
    for (const [index, category] of seed.categories.entries()) {
      const { id } = await trx.insertInto("categories").values({ merchant_id: merchantId, name: category.name, sort_order: index }).returning("id").executeTakeFirstOrThrow();
      await trx
        .insertInto("category_dishes")
        .values(category.dishes.map((esbId, order) => ({ category_id: id, dish_id: dishIds[esbId], sort_order: order })))
        .execute();
    }
    return { merchantId, storeIds, dishIds };
  });
}

/**
 * Copies the ESB photos into Servana's storage: each dish's main photo and each store's banner as its
 * cover. A photo that fails leaves that dish without one and is reported, never retried silently.
 */
export async function copyEsbPhotos(
  db: Kysely<DB>,
  storage: ObjectStorage,
  seed: EsbMenuSeed,
  seeded: SeededEsbMenu,
  download: (url: string) => Promise<Uint8Array<ArrayBuffer>> = fetchImage,
): Promise<{ copied: number; failed: string[] }> {
  let copied = 0;
  const failed: string[] = [];
  for (const dish of seed.dishes) {
    if (!dish.image) continue;
    const dishId = seeded.dishIds[String(dish.esbId)];
    try {
      const key = `merchants/${seeded.merchantId}/dishes/${dishId}/${randomUUID()}.webp`;
      await storage.put(key, await download(dish.image), "image/webp");
      await db.insertInto("dish_images").values({ dish_id: dishId, url: storage.publicUrl(key), alt: `Foto ${dish.name}`, is_primary: true }).execute();
      copied++;
    } catch (error) {
      failed.push(`${dish.name}: ${(error as Error).message}`);
    }
  }
  for (const store of seed.stores) {
    if (!store.banner) continue;
    const storeId = seeded.storeIds[store.code];
    try {
      const key = `merchants/${seeded.merchantId}/stores/${storeId}/${randomUUID()}.png`;
      await storage.put(key, await download(store.banner), "image/png");
      await db.updateTable("stores").set({ cover_url: storage.publicUrl(key), cover_key: key }).where("id", "=", storeId).execute();
      copied++;
    } catch (error) {
      failed.push(`${store.name} cover: ${(error as Error).message}`);
    }
  }
  return { copied, failed };
}

async function fetchImage(url: string): Promise<Uint8Array<ArrayBuffer>> {
  const response = await fetch(url, { signal: AbortSignal.timeout(30_000) });
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  return new Uint8Array(await response.arrayBuffer());
}
