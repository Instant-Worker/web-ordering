import type { Kysely, Transaction } from "kysely";
import { hashPassword } from "@/server/auth/password";
import { normalizeEmail } from "@/server/auth/policy";
import type { DB } from "@/server/db/types";
import { addStarterRoles } from "@/server/staff/roles";
import { starterChannels, type StarterTiming } from "@/server/stores/starter-channels";
import { firstFreeSlug, slugify } from "./slug";

export interface SignupInput {
  businessName: string;
  fullName: string;
  email: string;
  password: string;
}

export type SignupResult = { ok: true; userId: string; merchantId: string; merchantSlug: string } | { ok: false; reason: "email_taken" };

/**
 * Creates everything a new merchant needs to take a first order, so sign-up is the only setup step
 * before the menu: the owner account, the merchant with default settings, an Owner role with every
 * permission plus the starting staff roles, one store with dine-in (table QR) and takeaway paid at the counter, cash and QRIS.
 * Everything else keeps the schema defaults and can be changed later in Servana Studio.
 */
export async function createMerchantAccount(db: Kysely<DB>, input: SignupInput): Promise<SignupResult> {
  const email = normalizeEmail(input.email);
  const passwordHash = await hashPassword(input.password);

  for (let attempt = 1; ; attempt++) {
    try {
      return await createInTransaction(db, input, email, passwordHash);
    } catch (error) {
      const pg = error as { code?: string; constraint?: string };
      // Two sign-ups racing for one email: the loser gets the same answer as a later attempt.
      if (pg.code === "23505" && pg.constraint === "users_email_key") return { ok: false, reason: "email_taken" };
      // Two businesses with the same name racing for one slug: a fresh read picks the next free one.
      if (pg.code === "23505" && pg.constraint === "merchants_slug_key" && attempt < SLUG_ATTEMPTS) continue;
      throw error;
    }
  }
}

const SLUG_ATTEMPTS = 5;

async function createInTransaction(
  db: Kysely<DB>,
  input: SignupInput,
  email: string,
  passwordHash: string,
): Promise<SignupResult> {
  return db.transaction().execute(async (trx) => {
    const existing = await trx.selectFrom("users").select("id").where("email", "=", email).executeTakeFirst();
    if (existing) return { ok: false, reason: "email_taken" } as const;

    const user = await trx
      .insertInto("users")
      .values({ email, full_name: input.fullName, password_hash: passwordHash, password_changed_at: new Date() })
      .returning("id")
      .executeTakeFirstOrThrow();
    const merchant = await seedMerchant(trx, { name: input.businessName, slug: await freeSlug(trx, slugify(input.businessName)) });
    await trx
      .insertInto("memberships")
      .values({ user_id: user.id, merchant_id: merchant.merchantId, role_id: merchant.ownerRoleId, status: "active" })
      .execute();
    return { ok: true, userId: user.id, merchantId: merchant.merchantId, merchantSlug: merchant.slug } as const;
  });
}

/** The first free slug of `base`, `base-2`, `base-3`… at the time of reading. */
export async function freeSlug(trx: Transaction<DB>, base: string): Promise<string> {
  const taken = await trx
    .selectFrom("merchants")
    .select("slug")
    .where((eb) => eb.or([eb("slug", "=", base), eb("slug", "like", `${base}-%`)]))
    .execute();
  return firstFreeSlug(base, new Set(taken.map((row) => row.slug)));
}

export interface SeededMerchant {
  merchantId: string;
  slug: string;
  ownerRoleId: string;
  storeId: string;
}

/**
 * A merchant with everything it needs to take a first order: default settings, an Owner role with every
 * permission plus the starting staff roles, one store with dine-in (table QR) and takeaway (paid at the counter unless
 * `paymentTiming` says otherwise), cash at the counter and QRIS.
 * Used by sign-up and by a platform admin adding a merchant for a client. Nobody is a member yet.
 */
export async function seedMerchant(
  trx: Transaction<DB>,
  input: { name: string; slug: string; storeName?: string; storeCode?: string; paymentTiming?: StarterTiming },
): Promise<SeededMerchant> {
  const merchant = await trx
    .insertInto("merchants")
    .values({ name: input.name, slug: input.slug })
    .returning("id")
    .executeTakeFirstOrThrow();
  await trx.insertInto("merchant_settings").values({ merchant_id: merchant.id }).execute();

  const role = await trx
    .insertInto("roles")
    .values({ merchant_id: merchant.id, name: "Owner", is_system: true })
    .returning("id")
    .executeTakeFirstOrThrow();
  const permissions = await trx.selectFrom("permissions").select("code").execute();
  if (permissions.length > 0) {
    await trx
      .insertInto("role_permissions")
      .values(permissions.map((p) => ({ role_id: role.id, permission_code: p.code })))
      .execute();
  }
  await addStarterRoles(trx, merchant.id);

  const store = await trx
    .insertInto("stores")
    .values({ merchant_id: merchant.id, code: input.storeCode ?? "UTAMA", name: input.storeName ?? input.name })
    .returning("id")
    .executeTakeFirstOrThrow();
  await trx
    .insertInto("store_channels")
    .values(starterChannels(store.id, input.paymentTiming ?? "pay_at_counter"))
    .execute();

  // Cash at the counter and QRIS are on from the start; the payment gateway is connected later, and
  // until then guests pay at the counter. The store has no list of its own, so it follows the merchant.
  await trx
    .insertInto("merchant_payment_methods")
    .values([
      { merchant_id: merchant.id, payment_method_code: "cash_at_counter" },
      { merchant_id: merchant.id, payment_method_code: "qris" },
    ])
    .execute();

  return { merchantId: merchant.id, slug: input.slug, ownerRoleId: role.id, storeId: store.id };
}

export interface SetupProgress {
  stores: { name: string; channels: string[] }[];
  dishCount: number;
  tableCount: number;
}

export async function getSetupProgress(db: Kysely<DB>, merchantId: string): Promise<SetupProgress> {
  const [storeRows, dishes, tables] = await Promise.all([
    db
      .selectFrom("stores as s")
      .leftJoin("store_channels as sc", (join) => join.onRef("sc.store_id", "=", "s.id").on("sc.is_enabled", "=", true))
      .select(["s.id", "s.name", "sc.channel"])
      .where("s.merchant_id", "=", merchantId)
      .where("s.deleted_at", "is", null)
      .orderBy("s.name")
      .orderBy("sc.channel")
      .execute(),
    db
      .selectFrom("dishes")
      .select((eb) => eb.fn.countAll<string>().as("n"))
      .where("merchant_id", "=", merchantId)
      .where("kind", "=", "item")
      .where("deleted_at", "is", null)
      .executeTakeFirstOrThrow(),
    db
      .selectFrom("dining_tables as t")
      .innerJoin("stores as s", "s.id", "t.store_id")
      .select((eb) => eb.fn.countAll<string>().as("n"))
      .where("s.merchant_id", "=", merchantId)
      .where("t.is_active", "=", true)
      .executeTakeFirstOrThrow(),
  ]);
  const stores = new Map<string, { name: string; channels: string[] }>();
  for (const row of storeRows) {
    const store = stores.get(row.id) ?? { name: row.name, channels: [] };
    if (row.channel) store.channels.push(row.channel);
    stores.set(row.id, store);
  }
  return { stores: [...stores.values()], dishCount: Number(dishes.n), tableCount: Number(tables.n) };
}
