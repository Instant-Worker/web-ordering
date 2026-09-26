import path from "node:path";
import { Kysely, PostgresDialect } from "kysely";
import { Client, Pool } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { authenticate, listMerchantAccess } from "@/server/auth/service";
import { migrate } from "@/server/db/migrations";
import type { DB } from "@/server/db/types";
import { createMerchantAccount, getSetupProgress } from "@/server/onboarding/service";
import { firstFreeSlug, slugify } from "@/server/onboarding/slug";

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

    expect(await getSetupProgress(db, access.merchantId)).toEqual({
      stores: [{ name: "Kopi Senja", channels: ["dine_in", "takeaway"] }],
      dishCount: 0,
      tableCount: 0,
    });
    const qris = await db
      .selectFrom("store_payment_methods as spm")
      .innerJoin("merchant_payment_methods as mpm", "mpm.id", "spm.merchant_payment_method_id")
      .select("mpm.payment_method_code")
      .where("mpm.merchant_id", "=", access.merchantId)
      .execute();
    expect(qris.map((row) => row.payment_method_code)).toEqual(["qris"]);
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
