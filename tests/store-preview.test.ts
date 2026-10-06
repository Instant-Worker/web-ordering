import path from "node:path";
import { Kysely, PostgresDialect } from "kysely";
import { Client, Pool } from "pg";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { migrate } from "@/server/db/migrations";
import type { DB } from "@/server/db/types";

vi.mock("server-only", () => ({}));

const { getGuestLook } = await import("@/server/brand/guest-look");
const config = await import("@/server/stores/config");
const { loadOrderPage } = await import("@/server/order/menu");

// Runs only with a disposable database: TEST_DATABASE_URL=postgres://... npm test
const testDatabaseUrl = process.env.TEST_DATABASE_URL;

describe.skipIf(!testDatabaseUrl)("store preview look against PostgreSQL", () => {
  let db: Kysely<DB>;
  let nostro: string;
  let kopi: string;

  beforeAll(async () => {
    const client = new Client({ connectionString: testDatabaseUrl });
    await client.connect();
    await client.query("DROP SCHEMA public CASCADE; CREATE SCHEMA public;");
    await migrate(client, path.join(process.cwd(), "db/migrations"));
    await client.end();
    db = new Kysely<DB>({ dialect: new PostgresDialect({ pool: new Pool({ connectionString: testDatabaseUrl }) }) });
    const [a, b] = await db
      .insertInto("merchants")
      .values([
        { name: "Nostro Cafe", slug: "nostro-cafe", status: "active" },
        { name: "Kopi Lain", slug: "kopi-lain", status: "active" },
      ])
      .returning("id")
      .execute();
    nostro = a.id;
    kopi = b.id;
    // Nostro saved a brand; Kopi Lain only has the colours it set in settings before brands existed.
    await db
      .insertInto("merchant_settings")
      .values([
        { merchant_id: nostro },
        { merchant_id: kopi, extra: JSON.stringify({ theme: { primary: "#7a3e1d", accent: "#e0a526" } }) },
      ])
      .execute();
    await db
      .insertInto("merchant_brand")
      .values({
        merchant_id: nostro,
        brand_name: "Nostro",
        tagline: "Kopi dan pasta",
        primary_color: "#f5c400",
        secondary_color: "#211c18",
        accent_color: "#b44e2b",
        display_font: "warm",
        guest_salutation: "Kak",
        instagram: "nostrocafe",
        version: 1,
      })
      .execute();
    for (const [merchantId, code] of [
      [nostro, "KMG"],
      [kopi, "BLK"],
    ] as const) {
      const store = await config.createStore(
        db,
        { merchantId, membershipId: null },
        config.parseStoreInput({ code, name: `Toko ${code}`, address: "", phone: "", timezone: "", isActive: true }),
      );
      await db.insertInto("store_channels").values({ store_id: store, channel: "takeaway", is_enabled: true }).onConflict((oc) => oc.doNothing()).execute();
    }
  });

  afterAll(async () => {
    await db?.destroy();
  });

  it("dresses the preview exactly as Servana Order dresses the guest page", async () => {
    for (const [merchantId, slug, code] of [
      [nostro, "nostro-cafe", "KMG"],
      [kopi, "kopi-lain", "BLK"],
    ] as const) {
      const page = await loadOrderPage(db, slug, { kind: "store", storeCode: code, channel: "takeaway" });
      const look = await getGuestLook(db, merchantId);
      expect(page).not.toBeNull();
      const { coverUrl, ...brand } = page!.tenant.brand!;
      void coverUrl;
      expect(look).toEqual({ name: page!.tenant.name, theme: page!.tenant.theme, brand });
    }
  });

  it("reads only the merchant it is asked for", async () => {
    const [mine, theirs] = await Promise.all([getGuestLook(db, nostro), getGuestLook(db, kopi)]);
    expect(mine).toMatchObject({ name: "Nostro", brand: { tagline: "Kopi dan pasta", salutation: "Kak", displayFont: "warm" } });
    expect(mine!.brand.cssVars["--brand-primary"]).toBe("#f5c400");
    expect(theirs).toMatchObject({ name: "Kopi Lain", brand: { tagline: null, salutation: null, displayFont: "classic" } });
    expect(theirs!.theme.primary).toBe("#7a3e1d");
    expect(theirs!.brand.cssVars["--brand-primary"]).not.toBe("#f5c400");
  });

  it("returns nothing for a merchant that does not exist or was deleted", async () => {
    expect(await getGuestLook(db, "00000000-0000-4000-8000-000000000000")).toBeNull();
    await db.updateTable("merchants").set({ deleted_at: new Date() }).where("id", "=", kopi).execute();
    expect(await getGuestLook(db, kopi)).toBeNull();
  });
});
