import path from "node:path";
import { Kysely, PostgresDialect } from "kysely";
import { Client, Pool } from "pg";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { authenticate, listMerchantAccess } from "@/server/auth/service";
import { migrate } from "@/server/db/migrations";
import type { DB } from "@/server/db/types";
import { createMerchantAccount } from "@/server/onboarding/service";
import { firstFreeSlug, slugify } from "@/server/onboarding/slug";
import { checkMerchantCoverage, getStoreMethods } from "@/server/payments/methods";

vi.mock("server-only", () => ({}));

describe("slugs", () => {
  it.each([
    ["Kopi Kenangan Senja!", "kopi-kenangan-senja"],
    ["  Warung Bu Tini  ", "warung-bu-tini"],
    ["Café Olé", "cafe-ole"],
    ["Roti & Kopi", "roti-dan-kopi"],
    ["!!!", "merchant"],
  ])("%j → %j", (name, slug) => {
    expect(slugify(name)).toBe(slug);
  });

  it("stays short and never ends with a dash", () => {
    const slug = slugify("a".repeat(47) + " b c");
    expect(slug.length).toBeLessThanOrEqual(48);
    expect(slug.endsWith("-")).toBe(false);
  });

  it("appends the first free number", () => {
    expect(firstFreeSlug("kopi", new Set())).toBe("kopi");
    expect(firstFreeSlug("kopi", new Set(["kopi", "kopi-2"]))).toBe("kopi-3");
  });
});

// Runs only with a disposable database: TEST_DATABASE_URL=postgres://... npm test
const testDatabaseUrl = process.env.TEST_DATABASE_URL;
const signup = (email: string, businessName = "Kopi Senja") => ({
  businessName,
  fullName: "Rina",
  email,
  password: "password-rina-1",
});

describe.skipIf(!testDatabaseUrl)("sign-up against PostgreSQL", () => {
  let db: Kysely<DB>;

  beforeAll(async () => {
    const client = new Client({ connectionString: testDatabaseUrl });
    await client.connect();
    await client.query("DROP SCHEMA public CASCADE; CREATE SCHEMA public;");
    await migrate(client, path.join(process.cwd(), "db/migrations"));
    await client.end();
    db = new Kysely<DB>({ dialect: new PostgresDialect({ pool: new Pool({ connectionString: testDatabaseUrl }) }) });
  });

  afterAll(async () => {
    await db?.destroy();
  });

  it("creates an owner who can sign in and manage a ready store", async () => {
    const result = await createMerchantAccount(db, signup("Rina@Example.id"));
    expect(result).toMatchObject({ ok: true, merchantSlug: "kopi-senja" });
    if (!result.ok) return;

    expect(await authenticate(db, "rina@example.id", "password-rina-1", { ip: null, userAgent: null })).toEqual({
      ok: true,
      userId: result.userId,
    });
    const [access] = await listMerchantAccess(db, {
      sessionId: "test",
      userId: result.userId,
      email: "rina@example.id",
      fullName: "Rina",
      isPlatformAdmin: false,
    });
    expect(access).toMatchObject({ merchantSlug: "kopi-senja", roleName: "Owner" });
    const allPermissions = await db.selectFrom("permissions").select("code").execute();
    expect(access.permissions.size).toBe(allPermissions.length);

    // One store, named after the business until "Ceritakan usaha" asks for the outlet (#159).
    expect(await db.selectFrom("stores").select(["name", "code"]).where("merchant_id", "=", access.merchantId).execute()).toEqual([
      { name: "Kopi Senja", code: "UTAMA" },
    ]);
    // A new store starts with Bayar di kasir (CASHAC) on, the one channel that can never be switched off (PAY-10).
    const payChannels = await db.selectFrom("store_pay_channels").select(["channel", "is_enabled"]).where("store_id", "in", db.selectFrom("stores").select("id").where("merchant_id", "=", access.merchantId)).orderBy("sort_order").execute();
    expect(payChannels[0]).toEqual({ channel: "pay_at_counter", is_enabled: true });
    const methods = await db
      .selectFrom("merchant_payment_methods")
      .select(["payment_method_code", "is_enabled"])
      .where("merchant_id", "=", access.merchantId)
      .execute();
    expect(methods.sort((a, b) => a.payment_method_code.localeCompare(b.payment_method_code))).toEqual([
      { payment_method_code: "cash_at_counter", is_enabled: true },
      { payment_method_code: "qris", is_enabled: true },
    ]);
    // No gateway yet, so guests pay at the counter (#159) and the store passes the coverage check.
    const channels = await db
      .selectFrom("store_channels as sc")
      .innerJoin("stores as s", "s.id", "sc.store_id")
      .select(["sc.channel", "sc.payment_timing"])
      .where("s.merchant_id", "=", access.merchantId)
      .orderBy("sc.channel")
      .execute();
    expect(channels).toEqual([
      { channel: "dine_in", payment_timing: "pay_at_counter" },
      { channel: "takeaway", payment_timing: "pay_at_counter" },
    ]);
    await expect(checkMerchantCoverage(db, access.merchantId)).resolves.toBeUndefined();
    // The store follows the merchant's list, so a method turned on later is taken there too.
    const [store] = await db.selectFrom("stores").select("id").where("merchant_id", "=", access.merchantId).execute();
    expect(await getStoreMethods(db, access.merchantId, store.id)).toBeNull();

    // A new merchant does not ask guests for a phone number by default (#387).
    const settings = await db.selectFrom("merchant_settings").select("require_phone").where("merchant_id", "=", access.merchantId).executeTakeFirstOrThrow();
    expect(settings.require_phone).toBe(false);
  });

  it("leaves the phone setting of a merchant made before as it was: only the creation path changed (#387)", async () => {
    // The column default is untouched, so a merchant row made any other way, as every existing one was, keeps it.
    const older = await db.insertInto("merchants").values({ name: "Warung Lama", slug: "warung-lama" }).returning("id").executeTakeFirstOrThrow();
    await db.insertInto("merchant_settings").values({ merchant_id: older.id }).execute();
    const settings = await db.selectFrom("merchant_settings").select("require_phone").where("merchant_id", "=", older.id).executeTakeFirstOrThrow();
    expect(settings.require_phone).toBe(true);
  });

  it("refuses an email that is already registered, in any case", async () => {
    expect(await createMerchantAccount(db, signup(" RINA@example.id "))).toEqual({ ok: false, reason: "email_taken" });
  });

  it("gives a second business with the same name its own slug", async () => {
    expect(await createMerchantAccount(db, signup("budi@example.id"))).toMatchObject({ merchantSlug: "kopi-senja-2" });
  });

  it("gives each of several same-name sign-ups at once its own slug", async () => {
    const results = await Promise.all(
      [1, 2, 3, 4].map((n) => createMerchantAccount(db, { ...signup(`serentak${n}@example.id`), businessName: "Warung Serentak" })),
    );
    const slugs = results.map((result) => (result.ok ? result.merchantSlug : result.reason));
    expect(new Set(slugs)).toEqual(new Set(["warung-serentak", "warung-serentak-2", "warung-serentak-3", "warung-serentak-4"]));
  });
});
